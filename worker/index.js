// 流程管理填写页 Worker：静态页面（public/）+ 五个 JSON 接口（系统设计 5.2）。
// 数据全在 D1 的两张单行表 page、submission；不放机器人ID、文件路径、工作项内容。
const MAX_BODY = 1024 * 1024;
const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const json = (status, obj) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });

const badJson = () => json(400, { error: "不是合格的 JSON" });
const noRoute = () => json(404, { error: "没有这个网址" });
const badMethod = () => json(405, { error: "方法不对" });

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyStr = (v) => typeof v === "string" && v.length > 0;

/** 读请求体；超过 1 MB 回 null（调用方回 413），不是对象 JSON 回 undefined（回 400）。 */
async function readBody(request) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (Number.isFinite(len) && len > MAX_BODY) return { tooBig: true };
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY) return { tooBig: true };
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return { bad: true };
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { bad: true };
  }
  if (!isObj(body)) return { bad: true };
  return { body };
}

async function getPage(env) {
  const [p, s] = await env.DB.batch([
    env.DB.prepare("SELECT page_id, content FROM page WHERE id = 1"),
    env.DB.prepare("SELECT submit_id, page_id, content, taken_at FROM submission WHERE id = 1"),
  ]);
  const prow = p.results && p.results[0];
  const srow = s.results && s.results[0];
  let page = null;
  if (prow) {
    try {
      page = JSON.parse(prow.content);
    } catch {
      page = null;
    }
  }
  let submitState = "没交";
  if (srow) {
    if (srow.content !== null && srow.content !== undefined) submitState = "已交";
    else if (srow.taken_at !== null && srow.taken_at !== undefined) submitState = "已取走";
  }
  return {
    page,
    submit_state: submitState,
    submit_id: srow ? srow.submit_id : null,
  };
}

async function postPage(env, body) {
  const page = body.page;
  if (!isObj(page) || !nonEmptyStr(page["页面编号"])) {
    return json(400, { error: "缺 page 或页面编号" });
  }
  const pageId = page["页面编号"];
  const text = JSON.stringify(page);
  const now = Date.now();
  // 有没取走的提交就不换页面；换页面和删旧提交在同一批里做
  const [up, del] = await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO page (id, page_id, content, updated_at)
         SELECT 1, ?1, ?2, ?3
         WHERE NOT EXISTS (SELECT 1 FROM submission WHERE id = 1 AND content IS NOT NULL)
         ON CONFLICT(id) DO UPDATE SET page_id = excluded.page_id, content = excluded.content, updated_at = excluded.updated_at`,
      )
      .bind(pageId, text, now),
    env.DB.prepare("DELETE FROM submission WHERE id = 1 AND content IS NULL"),
  ]);
  if (!up.meta || up.meta.changes !== 1) {
    return json(409, { error: "还有没取走的提交，先取回再更新页面" });
  }
  return json(200, { ok: true });
}

async function postSubmit(env, body) {
  if (!nonEmptyStr(body["页面编号"]) || !nonEmptyStr(body["提交编号"]) || !Array.isArray(body["项"])) {
    return json(400, { error: "缺字段" });
  }
  const pageId = body["页面编号"];
  const sid = body["提交编号"];
  const text = JSON.stringify(body);
  const now = Date.now();
  const replace = nonEmptyStr(body["替换提交编号"]) ? body["替换提交编号"] : null;
  // 页面编号对得上、没有被取走，才收；有没取走的提交时，要“替换提交编号”对得上（或同一份重发）才覆盖。一条语句带条件完成
  const r = await env.DB
    .prepare(
      `INSERT INTO submission (id, submit_id, page_id, content, submitted_at, taken_at)
       SELECT 1, ?1, ?2, ?3, ?4, NULL
       WHERE EXISTS (SELECT 1 FROM page WHERE id = 1 AND page_id = ?2)
         AND NOT EXISTS (SELECT 1 FROM submission WHERE id = 1 AND taken_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM submission WHERE id = 1 AND content IS NOT NULL
                         AND submit_id IS NOT ?5 AND submit_id <> ?1)
       ON CONFLICT(id) DO UPDATE SET
         submit_id = excluded.submit_id,
         page_id = excluded.page_id,
         content = excluded.content,
         submitted_at = excluded.submitted_at,
         taken_at = NULL`,
    )
    .bind(sid, pageId, text, now, replace)
    .run();
  if (r.meta && r.meta.changes === 1) return json(200, { ok: true, submit_id: sid });

  const [p, s] = await env.DB.batch([
    env.DB.prepare("SELECT page_id FROM page WHERE id = 1"),
    env.DB.prepare("SELECT submit_id, taken_at, content IS NOT NULL AS pending FROM submission WHERE id = 1"),
  ]);
  const prow = p.results && p.results[0];
  const srow = s.results && s.results[0];
  if (!prow || prow.page_id !== pageId) {
    return json(409, { error: "页面不是最新的，请刷新页面再填", reason: "旧页面" });
  }
  if (srow && srow.taken_at !== null && srow.taken_at !== undefined) {
    return json(409, { error: "萧何已经取走，请跟他说一声", reason: "已取走" });
  }
  if (srow && srow.pending) {
    return json(409, { error: "网站上有一份还没取走的提交，页面要先读它再合并交", reason: "有未取提交" });
  }
  return json(409, { error: "页面不是最新的，请刷新页面再填", reason: "旧页面" });
}

async function getSubmission(env) {
  const row = await env.DB
    .prepare("SELECT content FROM submission WHERE id = 1 AND content IS NOT NULL")
    .first();
  if (!row || row.content === null || row.content === undefined) {
    return json(404, { error: "没有待取的提交" });
  }
  let submission;
  try {
    submission = JSON.parse(row.content);
  } catch {
    return json(404, { error: "没有待取的提交" });
  }
  return json(200, { submission });
}

async function postTaken(env, body) {
  if (!nonEmptyStr(body["submit_id"])) {
    return json(400, { error: "缺 submit_id" });
  }
  const sid = body["submit_id"];
  const now = Date.now();
  const [up, sel] = await env.DB.batch([
    env.DB
      .prepare(
        "UPDATE submission SET content = NULL, taken_at = ?1 WHERE id = 1 AND submit_id = ?2 AND content IS NOT NULL",
      )
      .bind(now, sid),
    env.DB.prepare("SELECT submit_id, taken_at FROM submission WHERE id = 1"),
  ]);
  const row = sel.results && sel.results[0];
  if (!row || row.submit_id !== sid) {
    return json(409, { error: "提交编号对不上，请重新取回" });
  }
  // 已经标过、编号相同的也回 200
  if ((up.meta && up.meta.changes === 1) || (row.taken_at !== null && row.taken_at !== undefined)) {
    return json(200, { ok: true });
  }
  return json(409, { error: "提交编号对不上，请重新取回" });
}

async function handleApi(request, env, path) {
  const method = request.method;
  const routes = {
    "/api/page": ["GET", "POST"],
    "/api/submit": ["POST"],
    "/api/submission": ["GET"],
    "/api/taken": ["POST"],
  };
  const allow = routes[path];
  if (!allow) return noRoute();
  if (!allow.includes(method)) return badMethod();

  if (method === "GET") {
    if (path === "/api/page") return json(200, await getPage(env));
    if (path === "/api/submission") return getSubmission(env);
    return badMethod();
  }

  const rb = await readBody(request);
  if (rb.tooBig) return json(413, { error: "内容超过 1 MB" });
  if (rb.bad) return badJson();
  if (path === "/api/page") return postPage(env, rb.body);
  if (path === "/api/submit") return postSubmit(env, rb.body);
  if (path === "/api/taken") return postTaken(env, rb.body);
  return noRoute();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path.startsWith("/api/")) {
        return await handleApi(request, env, path);
      }
      if (path === "/flow_diff.js") {
        if (request.method !== "GET" && request.method !== "HEAD") return badMethod();
        return env.ASSETS.fetch(request);
      }
      if (path === "/" || path === "/index.html" || path === "/app.js" || path === "/style.css") {
        if (request.method !== "GET" && request.method !== "HEAD") return badMethod();
        return env.ASSETS.fetch(request);
      }
      return noRoute();
    } catch {
      return json(500, { error: "网站出错了，请稍后再试" });
    }
  },
};
