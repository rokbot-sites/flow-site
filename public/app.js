"use strict";
// 流程管理填写页：新增、更新、弃用、恢复；本次变更由 window.flowDiff 算（不在这里另写算法）。
const DRAFT_KEY = "flow-site-draft-v2";
const OLD_DRAFT_KEY = "flow-site-draft-v1";
const ACTIONS = ["新增", "更新", "弃用", "恢复"];
const DECIDER_VALUES = ["负责机器人", "主公"];
const normName = (s) => s.normalize('NFKC').trim().toLowerCase();

let PAGE = null;
let STATE = null;
let draft = null;
let selIndex = 0;
let tried = false;
let statusMsg = "";
let pageDirty = false;
let noticeMsg = "";
let fetchError = "";
let freshNodes = new Set();
let lastKey = 0;
let lastStamp = 0;
let knownKeys = new Set(); // 这个网页上次存盘时草稿里有哪些项，少了的记进“删掉”
let busy = false;
let xs = [];

const $ = (id) => document.getElementById(id);

function el(tag, props, kids) {
  const n = document.createElement(tag);
  for (const k in props || {}) {
    if (k === "dataset") Object.assign(n.dataset, props[k]);
    else if (k === "style") Object.assign(n.style, props[k]);
    else n[k] = props[k];
  }
  (kids || []).forEach((c) => {
    if (c !== null && c !== undefined) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return n;
}

function newKey(prefix) {
  lastKey += 1;
  return `${prefix}-${Date.now().toString(36)}-${lastKey}`;
}

function robotRows() {
  return (PAGE && Array.isArray(PAGE.机器人) && PAGE.机器人) || [];
}
function robotRow(name) {
  return robotRows().find((r) => r && r.名 === name) || null;
}
function canServe(name) {
  if (!name || name === "主公") return false;
  const row = robotRow(name);
  return !!row && row.状态 !== "离队";
}
function availableRows() {
  return robotRows().filter((r) => r && r.名 && r.状态 !== "离队");
}
function isOnDuty(name) {
  return canServe(name);
}
function flows() {
  return (PAGE && Array.isArray(PAGE.流程) && PAGE.流程) || [];
}
function pageFlow(type) {
  return flows().find((f) => f.类型 === type) || null;
}
function activeItem() {
  if (!draft) return null;
  return draft.items.find((i) => i.key === draft.activeKey) || null;
}

// 改于：毫秒，同一个网页里只增不减
function stamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}
function reviewing() {
  return (PAGE && Array.isArray(PAGE.审核中) && PAGE.审核中) || [];
}
function reviewOf(type) {
  return reviewing().find((r) => r.类型 === type) || null;
}
function sameRef(a, b) {
  return !!a && !!b && a.批次 === b.批次 && a.项 === b.项;
}
function refOf(r) {
  return { 批次: r.批次, 项: r.项 };
}

function buildContent(item) {
  const x = { 动作: item.动作, 类型: item.类型 };
  if (item.动作 === "放弃") return { ...x, 改自: { ...item.改自 } };
  x.底版版本 = item.动作 === "新增" ? 0 : item.底版版本;
  if (item.动作 === "新增" && item.复制自) x.复制自 = { 类型: item.复制自.类型, 版本: item.复制自.版本 };
  if (item.动作 === "新增" || item.动作 === "更新") {
    x.负责机器人 = item.负责机器人 || "";
    x.节点 = (item.节点 || []).map(nodeForSubmit);
  } else {
    x.原因 = item.原因 || "";
  }
  if (item.改自) x.改自 = { ...item.改自 };
  return x;
}
function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}
function sameContent(a, b) {
  return stable(a) === stable(b);
}
// 交过以后又改过
function editedSinceSent(item) {
  return !!item.已交 && !sameContent(buildContent(item), item.已交.内容);
}
function receiptOf(item) {
  if (!item.已交) return null;
  const list = (PAGE && PAGE.已收提交) || [];
  return (
    list.find((r) => r.提交编号 === item.已交.提交编号 && (r.类型 === item.已交.内容.类型 || r.类型 === null)) || null
  );
}

// 按交过的内容（网站上没通过的那一版，或另一台电脑交的那份）生成草稿项
function itemFromContent(x, ref, type) {
  const name = type || x.类型;
  const base = pageFlow(name);
  const item = {
    key: newKey(x.动作),
    动作: x.动作,
    类型: name,
    改于: stamp(),
  };
  if (ref) item.改自 = { 批次: ref.批次, 项: ref.项 };
  if (x.动作 === "放弃") return item;
  item.底版版本 = x.底版版本;
  item.复制自 = x.复制自 ? { 类型: x.复制自.类型, 版本: x.复制自.版本 } : null;
  item.负责机器人 = x.负责机器人 !== undefined ? x.负责机器人 : (base && base.负责机器人) || "";
  item.节点 = Array.isArray(x.节点)
    ? x.节点.map((n) => makeNode(n, "submitted"))
    : ((base && base.节点) || []).map((n) => makeNode(n, true));
  item.原因 = x.原因 || "";
  return item;
}

function makeNode(n, withOrig) {
  const o = {
    名: n && typeof n.名 === "string" ? n.名 : "",
    人: n && Array.isArray(n.人) ? n.人.slice() : [],
    工作内容: n && typeof n.工作内容 === "string" ? n.工作内容 : "",
    做完后通知负责机器人: !!(n && n.做完后通知负责机器人),
    由谁定: n && typeof n.由谁定 === "string" ? n.由谁定 : "",
    要主公定: !!(n && n.要主公定),
    定什么: n && typeof n.定什么 === "string" ? n.定什么 : "",
    上线: !!(n && n.上线),
    退回次数上限: n && n.退回次数上限 !== null && n.退回次数上限 !== undefined ? n.退回次数上限 : 2,
  };
  // withOrig：页面内容里的节点看“号”；交过的内容里的节点看“原号”
  const orig = withOrig === "submitted" ? n && n.原号 : withOrig && n ? n.号 : null;
  if (orig !== null && orig !== undefined && String(orig) !== "") o.原号 = String(orig);
  return o;
}


// 批准步：机器人固定是主公，藏起来的工作内容、由谁定、通知不交（草稿里留着，取消勾选还在）
function nodeForSubmit(n) {
  const boss = !!n.要主公定;
  const o = {};
  if (n.原号 !== null && n.原号 !== undefined && String(n.原号) !== "") o.原号 = String(n.原号);
  o.名 = n.名 || "";
  o.人 = nodePeople(n).slice();
  o.工作内容 = boss ? "" : n.工作内容 || "";
  o.做完后通知负责机器人 = !boss && !!n.做完后通知负责机器人;
  o.由谁定 = boss ? "" : n.由谁定 || "";
  o.要主公定 = boss;
  o.定什么 = boss ? n.定什么 || "" : "";
  o.上线 = !!n.上线;
  o.退回次数上限 = n.退回次数上限 === undefined ? 2 : n.退回次数上限;
  return o;
}

function blankNewItem() {
  return {
    key: newKey("新增"),
    动作: "新增",
    类型: "",
    改于: stamp(),
    复制自: null,
    负责机器人: "",
    节点: [],
  };
}

function copyNewItem(src) {
  const item = {
    key: newKey("新增"),
    动作: "新增",
    类型: "",
    改于: stamp(),
    复制自: { 类型: src.类型, 版本: src.版本 },
    负责机器人: src.负责机器人 || "",
    节点: (src.节点 || []).map((n) => makeNode(n, true)),
  };
  return item;
}

function pruneTemp() {
  if (draft) draft.items = draft.items.filter((i) => !i._temp);
}

function existingItem(action, type, opts) {
  const found = draft.items.find((i) => i.动作 === action && i.类型 === type);
  const autoTemp = opts && opts.temp ? true : opts && opts.filled ? false : ((action === "弃用" || action === "恢复") && (!found || !!found._temp));
  if (found && !autoTemp) {
    if (found._temp) found.改于 = stamp();
    delete found._temp;
  }
  if (!autoTemp) {
    // 同一个已有类型在一批里只算一个动作，反复改只留最后结果（“放弃这一版”另算）
    draft.items = draft.items.filter((i) => {
      if (found && i.key === found.key) return true;
      if (i._temp && i.动作 === action) return false;
      return !(i.类型 === type && i.动作 !== action && i.动作 !== "新增" && i.动作 !== "放弃" && action !== "新增");
    });
  }
  if (found) return found;
  const base = pageFlow(type);
  if (!base) return null;
  const item = {
    key: newKey(action),
    动作: action,
    类型: type,
    改于: stamp(),
    底版版本: base.版本,
    复制自: null,
    负责机器人: base.负责机器人 || "",
    节点: (base.节点 || []).map((n) => makeNode(n, true)),
    原因: "",
  };
  if (autoTemp) item._temp = true;
  draft.items.push(item);
  return item;
}

function markTouched(item) {
  if (!item) return;
  delete item._temp;
  item.改于 = stamp();
  if (item.动作 === "新增") return;
  draft.items = draft.items.filter((i) => {
    if (i.key === item.key) return true;
    if (i.动作 === item.动作 && i._temp) return false;
    if (i.动作 !== "新增" && i.动作 !== "放弃" && i.类型 === item.类型 && i.动作 !== item.动作) return false;
    return true;
  });
}

// 一项在两个网页之间按什么认：已有流程按动作＋类型，新增按项自己的 key
function mergeKey(i) {
  return i.动作 === "新增" ? i.key : `${i.动作}|${i.类型}`;
}
function readStored() {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY));
    return saved && saved.v === 2 && Array.isArray(saved.items) ? saved : null;
  } catch {
    return null;
  }
}
// 把浏览器里存着的草稿并进这个网页：改于新的赢；删掉的比删除时间早的不复活
function mergeStored(saved) {
  if (!draft) return;
  const mine = new Map(draft.items.filter((i) => !i._temp).map((i) => [mergeKey(i), i]));
  const gone = { ...draft.删掉 };
  const del = (k, t) => {
    gone[k] = Math.max(gone[k] || 0, t);
  };
  knownKeys.forEach((k) => {
    if (!mine.has(k)) del(k, stamp());
  });
  Object.entries((saved && saved.删掉) || {}).forEach(([k, t]) => del(k, t));
  const theirs = new Map(((saved && saved.items) || []).map((i) => [mergeKey(i), i]));
  const active = activeItem();
  const items = [];
  new Set([...mine.keys(), ...theirs.keys()]).forEach((k) => {
    const a = mine.get(k);
    const b = theirs.get(k);
    const win = !a ? b : !b ? a : (b.改于 || 0) > (a.改于 || 0) ? b : a;
    if (gone[k] !== undefined && (win.改于 || 0) <= gone[k]) return;
    const sent = [a && a.已交, b && b.已交].filter(Boolean).sort((x, y) => (x.提交编号 < y.提交编号 ? 1 : -1))[0];
    if (sent) win.已交 = sent;
    items.push(win);
  });
  const keys = new Set(items.map(mergeKey));
  draft.items.filter((i) => i._temp && !keys.has(mergeKey(i))).forEach((i) => items.push(i));
  draft.items = items;
  draft.删掉 = gone;
  if (saved) {
    draft.上次提交编号 = saved.上次提交编号 || null;
    draft.代带 = saved.代带 || [];
  }
  knownKeys = keys;
  if (active && !items.includes(active)) {
    const same = items.find((i) => mergeKey(i) === mergeKey(active));
    draft.activeKey = same ? same.key : null;
  }
}

// 上次提交编号只在提交成功时写（lastSubmit），其他存盘保留浏览器里已有的
function saveDraft(lastSubmit, carriedKeys) {
  if (!draft) return;
  mergeStored(readStored());
  if (lastSubmit) {
    draft.上次提交编号 = lastSubmit;
    draft.代带 = carriedKeys || [];
  }
  // 存之前先重算“无改”，免得刚改完就刷新时，改过的草稿被当成没改
  draft.items.filter((i) => i.动作 === "更新").forEach(computeOne);
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, items: draft.items.filter((i) => !i._temp) }));
  } catch {
    // 浏览器不让存时，本次会话仍可继续用
  }
}

// 打开页面和重新读内容后：交过的、指着已经结束那一版的草稿项先收拾掉
function reconcileDraft() {
  mergeStored(readStored());
  const notes = [];
  const drop = new Set();
  draft.items.forEach((item) => {
    if (item._temp) return;
    const got = receiptOf(item);
    if (got && got.收下 && !editedSinceSent(item)) {
      drop.add(item);
      return;
    }
    if (got && !got.收下 && got.原因 === "含敏感内容") {
      drop.add(item);
      notes.push(`类型“${item.类型}”含敏感内容，已清掉，请重新填`);
      return;
    }
    if (item.改自) {
      const open = reviewing().some((r) => r.结果 === "未通过" && sameRef(r, item.改自));
      if (!open) {
        if (item.动作 === "放弃") {
          drop.add(item);
          notes.push(`类型“${item.类型}”没通过的那一版已经处理完，不用再放弃`);
          return;
        }
        delete item.改自;
        delete item.网站稿;
      }
    }
    // 打开过又改回原样的更新，底版变了就不留
    const base = item.动作 === "更新" ? pageFlow(item.类型) : null;
    if (base && item.无改 && item.底版版本 !== base.版本) drop.add(item);
  });
  drop.forEach((item) => {
    const k = mergeKey(item);
    draft.删掉[k] = item.改于 || 0;
    knownKeys.delete(k);
  });
  draft.items = draft.items.filter((i) => !drop.has(i));
  if (notes.length) noticeMsg = notes.join("；");
}

// 这一项现在能不能交、要提示什么（现算，不存盘）
function statusOf(item) {
  const notes = [];
  const got = receiptOf(item);
  if (got && !got.收下) notes.push(`没收下：${got.原因}`);
  if (item.动作 === "放弃") return { block: false, notes };
  const stop = (text) => ({ block: true, notes: [...notes, text] });
  if (draft.items.some((i) => i.动作 === "放弃" && i.类型 === item.类型)) return stop("先交“放弃这一版”，处理完再交这一项");
  if (ownPending(item) || (item.动作 !== "新增" && pendingType(item.类型))) {
    return stop(
      editedSinceSent(item)
        ? "这个流程在审核中，你后来又改过；可以等结果，或请萧何标不通过后再交"
        : "这个流程审核中，处理完再改；想现在改，跟萧何说",
    );
  }
  if (item.动作 === "新增") {
    const clash = findNameClash(item, true);
    if (clash) notes.push(nameClashMessage(item, clash, true));
    return { block: false, notes };
  }
  const base = pageFlow(item.类型);
  if (!base) return stop("状态变了，这一项作废：找不到这个流程");
  if (item.动作 === "更新" && base.状态 === "弃用") return stop("流程已弃用，恢复后再改");
  if (item.动作 === "弃用" && base.状态 !== "在用") return stop("状态变了，这一项作废：它已经弃用了");
  if (item.动作 === "恢复" && base.状态 !== "弃用") return stop("状态变了，这一项作废：它没有弃用");
  if (item.底版版本 !== base.版本) return stop("底版已旧：看过后丢掉，或照新版重填");
  return { block: false, notes };
}
function pendingType(type) {
  const r = reviewOf(type);
  return !!r && r.结果 === "待审";
}
// 新增：自己交的那一版在审
function ownPending(item) {
  return (
    item.动作 === "新增" &&
    !!item.已交 &&
    reviewing().some((r) => r.结果 === "待审" && r.类型 === item.类型 && r.提交编号 === item.已交.提交编号)
  );
}
function continued(r) {
  return draft.items.some((i) => !i._temp && i.动作 !== "放弃" && sameRef(i.改自, r));
}
// 编辑区：edit 能改；lock 审核中只读；unpassed 没通过、还没点“接着改”
function editorMode(item) {
  if (!item) return "edit";
  if (item.动作 === "新增") return ownPending(item) ? "lock" : "edit";
  const r = reviewOf(item.类型);
  if (!r) return "edit";
  if (r.结果 === "待审") return "lock";
  return continued(r) ? "edit" : "unpassed";
}

// ---------- 没处理完的 ----------
function afterReviewButton() {
  selIndex = 0;
  statusMsg = "";
  markEdited();
  noticeMsg = "";
  saveDraft();
  renderAll();
}
function openItem(item) {
  draft.action = item.动作;
  draft.activeKey = item.key;
  draft.copyOn = item.动作 === "新增" && !!item.复制自;
  draft.copySrc = item.复制自 ? item.复制自.类型 : "";
}
function continueReview(r) {
  pruneTemp();
  const isNew = r.动作 === "新增";
  draft.items = draft.items.filter((i) => !(i.动作 === "放弃" && sameRef(i.改自, r)));
  const locals = draft.items.filter(
    (i) => i.动作 !== "放弃" && (isNew ? i.动作 === "新增" && normName(i.类型 || "") === normName(r.类型) : i.动作 !== "新增" && i.类型 === r.类型),
  );
  let item = locals.find((i) => i.网站稿 && sameRef(i.改自, r));
  if (!item) {
    const site = itemFromContent(r.提交的内容, refOf(r), r.类型);
    site.网站稿 = true;
    const bare = (i) => {
      const x = buildContent(i);
      delete x.改自;
      return x;
    };
    const mine = locals.filter((i) => computeOne(i).visible).pop();
    if (
      mine &&
      !sameContent(bare(mine), bare(site)) &&
      !window.confirm("本机还有一份没交的草稿。确定＝用网站上没通过的那一版，取消＝用本机草稿")
    ) {
      mine.类型 = r.类型;
      mine.改自 = refOf(r);
      mine.网站稿 = false;
      mine.改于 = stamp();
      item = mine;
    } else {
      draft.items = draft.items.filter((i) => !locals.includes(i));
      draft.items.push(site);
      item = site;
    }
  }
  openItem(item);
  afterReviewButton();
}
function abandonReview(r) {
  pruneTemp();
  const before = activeItem();
  draft.items = draft.items.filter((i) => !(i.动作 !== "放弃" && i.网站稿 && sameRef(i.改自, r)));
  if (!draft.items.some((i) => i.动作 === "放弃" && sameRef(i.改自, r))) {
    draft.items.push({ key: newKey("放弃"), 动作: "放弃", 类型: r.类型, 改自: refOf(r), 改于: stamp() });
  }
  // 正看着这一条的，回到只写那一句
  if (before && before.类型 === r.类型) {
    draft.activeKey = null;
    if (r.动作 !== "新增" && pageFlow(r.类型)) {
      draft.action = r.动作;
      const item = existingItem(r.动作, r.类型, { temp: true });
      draft.activeKey = item ? item.key : null;
    } else {
      ensureActiveForDraft();
    }
  }
  afterReviewButton();
}
function renderPending() {
  const box = $("pending");
  box.textContent = "";
  const list = reviewing();
  box.hidden = !list.length;
  if (!list.length) return;
  box.appendChild(el("h2", { textContent: "没处理完的" }));
  list.forEach((r) => {
    const failed = r.结果 === "未通过";
    const row = el("div", { className: "pending-item", dataset: { type: r.类型 } }, [
      el("b", { textContent: `${r.类型}｜${r.动作}｜第 ${r.拟版本} 版` }),
      el("span", { textContent: failed ? `没通过：${(r.原因 || []).join("；")}` : "审核中" }),
    ]);
    if (failed) {
      const go = el("button", { type: "button", className: "go-on", textContent: "接着改" });
      go.onclick = () => continueReview(r);
      const no = el("button", { type: "button", className: "give-up", textContent: "放弃这一版" });
      no.onclick = () => abandonReview(r);
      row.appendChild(go);
      row.appendChild(no);
    }
    box.appendChild(row);
  });
}


function eligibleTypes(action) {
  if (action === "更新" || action === "弃用") return flows().filter((f) => f.状态 === "在用");
  if (action === "恢复") return flows().filter((f) => f.状态 === "弃用");
  return [];
}
function versionText(f) {
  const r = reviewOf(f.类型);
  return `第 ${f.版本} 版` + (r && r.结果 === "待审" ? `，第 ${r.拟版本} 版（审核中）` : "");
}
function copyOptions(sel) {
  sel.textContent = "";
  flows().forEach((f) => {
    sel.appendChild(el("option", { value: f.类型, textContent: `${f.类型}（${f.状态}，${versionText(f)}）` }));
  });
}
function defaultType(action) {
  if (action !== "更新") return null;
  const arr = eligibleTypes(action);
  return arr.length ? arr[0].类型 : null;
}

function restoreDraft() {
  try {
    localStorage.removeItem(OLD_DRAFT_KEY);
  } catch {
    // 不让删也没关系，旧草稿不会再读
  }
  const saved = readStored();
  draft = {
    v: 2,
    action: "更新",
    activeKey: null,
    items: [],
    copyOn: false,
    copySrc: "",
    删掉: {},
    上次提交编号: null,
    代带: [],
  };
  knownKeys = new Set();
  if (saved && ACTIONS.includes(saved.action)) {
    Object.assign(draft, {
      action: saved.action,
      activeKey: saved.activeKey || null,
      items: saved.items,
      copyOn: !!saved.copyOn,
      copySrc: saved.copySrc || "",
      删掉: saved.删掉 || {},
      上次提交编号: saved.上次提交编号 || null,
      代带: saved.代带 || [],
    });
    knownKeys = new Set(draft.items.map(mergeKey));
    reconcileDraft();
  } else if (flows().length) {
    const item = defaultType("更新") ? existingItem("更新", defaultType("更新"), { temp: true }) : null;
    draft.activeKey = item ? item.key : null;
  } else {
    draft.action = "新增";
    const item = blankNewItem();
    draft.items.push(item);
    draft.activeKey = item.key;
  }
  keepActive();
  saveDraft();
}
function keepActive() {
  if (!activeItem()) {
    draft.activeKey = null;
    ensureActiveForDraft();
  }
}

function ensureActiveForDraft() {
  if (!draft) return;
  const active = activeItem();
  if (draft.action === "新增") {
    if (!active || active.动作 !== "新增") {
      let item = draft.items.find((i) => i.动作 === "新增");
      if (!item) {
        item = blankNewItem();
        draft.items.push(item);
      }
      draft.activeKey = item.key;
    }
    return;
  }
  if (!active || active.动作 !== draft.action) {
    const type = defaultType(draft.action);
    if (!type) {
      draft.activeKey = null;
      return;
    }
    const item = existingItem(draft.action, type, { temp: true });
    draft.activeKey = item ? item.key : null;
  }
}

function pct(v) {
  return v === undefined ? "" : String(v);
}

function ownerOptions(sel, value, extraNames) {
  sel.textContent = "";
  sel.appendChild(el("option", { value: "", textContent: "请选择" }));
  availableRows().forEach((r) => {
    const extra = r.状态 && r.状态 !== "在岗" ? `，${r.状态}` : "";
    sel.appendChild(el("option", { value: r.名, textContent: `${r.名}（${r.职责 || ""}${extra}）` }));
  });
  const names = [value, ...(extraNames || [])].filter((x) => x && !canServe(x));
  [...new Set(names)].forEach((name) => {
    sel.appendChild(el("option", { value: name, textContent: `${name}（已离队或不在通讯录）` }));
  });
  sel.value = value || "";
  if (sel.selectedIndex < 0) sel.value = "";
}

function itemHasContent(item) {
  if (!item) return false;
  return !!(String(item.类型 || "").trim() || (item.节点 || []).length || item.负责机器人 || item.复制自);
}

function markEdited() {
  pageDirty = true;
}

function setActive(action, clicked) {
  pruneTemp();
  draft.action = action;
  if (action === "新增") {
    draft.copyOn = false;
    draft.copySrc = "";
    const active = activeItem();
    let item = null;
    if (clicked && active && active.动作 === "新增" && itemHasContent(active)) {
      // 再点“新增”另加一个新类型，前面填的不动
      item = blankNewItem();
      draft.items.push(item);
    } else {
      item = active && active.动作 === "新增" ? active : null;
      if (!item) item = draft.items.find((i) => i.动作 === "新增" && !itemHasContent(i)) || null;
      if (!item) item = draft.items.find((i) => i.动作 === "新增") || null;
      if (!item) {
        item = blankNewItem();
        draft.items.push(item);
      }
    }
    draft.activeKey = item.key;
  } else {
    draft.copyOn = false;
    draft.copySrc = "";
    const active = activeItem();
    const eligible = eligibleTypes(action).map((f) => f.类型);
    let chosen = active && active.动作 === action && eligible.includes(active.类型) ? active : null;
    if (!chosen) {
      const arr = draft.items.filter((i) => i.动作 === action && eligible.includes(i.类型));
      chosen = arr.length ? arr[arr.length - 1] : null;
    }
    let type = chosen ? chosen.类型 : defaultType(action);
    if (!type) {
      draft.activeKey = null;
      selIndex = 0;
      statusMsg = "";
      noticeMsg = "";
      saveDraft();
      renderAll();
      return;
    }
    const item = chosen || existingItem(action, type, { temp: true });
    draft.activeKey = item ? item.key : null;
  }
  selIndex = 0;
  statusMsg = "";
  noticeMsg = "";
  saveDraft();
  renderAll();
}

function applyCopySource(src) {
  const active = activeItem();
  if (active) markTouched(active);
  if (active && active.动作 === "新增") {
    active.复制自 = { 类型: src.类型, 版本: src.版本 };
    active.负责机器人 = src.负责机器人 || "";
    active.节点 = (src.节点 || []).map((n) => makeNode(n, true));
    draft.copySrc = src.类型;
    draft.copyOn = true;
    selIndex = 0;
  } else {
    const item = copyNewItem(src);
    draft.items.push(item);
    draft.activeKey = item.key;
    draft.copySrc = src.类型;
    draft.copyOn = true;
    selIndex = 0;
  }
  statusMsg = "";
  markEdited();
  noticeMsg = "";
  saveDraft();
  renderAll();
}

function renderTop() {
  if (!draft) return;
  document.querySelectorAll(".act").forEach((b) => {
    b.setAttribute("aria-pressed", b.dataset.action === draft.action ? "true" : "false");
  });
  const active = activeItem();
  const isNew = draft.action === "新增";

  $("pick-label").hidden = isNew;
  $("pick").hidden = isNew;
  $("type-label").hidden = !isNew;
  $("type").hidden = !isNew;
  $("copy-wrap").hidden = !isNew;
  $("copy-note").hidden = !(isNew && draft.copyOn);
  $("copy-label").hidden = !(isNew && draft.copyOn);
  $("copy-src").hidden = !(isNew && draft.copyOn);

  if (isNew) {
    $("type").value = active ? active.类型 || "" : "";
  } else {
    const pick = $("pick");
    pick.textContent = "";
    const arr = eligibleTypes(draft.action);
    if (!arr.length) {
      pick.appendChild(
        el("option", {
          value: "",
          textContent:
            draft.action === "恢复"
              ? "没有已弃用的类型"
              : draft.action === "弃用"
                ? "没有在用的类型"
                : "没有可更新的类型",
        }),
      );
    } else {
      if (!active) pick.appendChild(el("option", { value: "", textContent: "请选择类型" }));
      arr.forEach((f) => {
        pick.appendChild(el("option", { value: f.类型, textContent: `${f.类型}（${versionText(f)}）` }));
      });
    }
    // 不能交的旧草稿点回来时，类型可能已经不在可选里
    if (active && active.动作 !== "新增" && active.类型 && !arr.some((f) => f.类型 === active.类型)) {
      pick.appendChild(el("option", { value: active.类型, textContent: active.类型 }));
    }
    const want = active && active.动作 !== "新增" && active.类型 ? active.类型 : "";
    pick.value = want;
    if (pick.selectedIndex < 0) pick.value = "";
  }

  if (isNew) {
    const cb = $("copy-on");
    cb.checked = !!draft.copyOn;
    const sel = $("copy-src");
    copyOptions(sel);
    if (draft.copyOn && draft.copySrc) sel.value = draft.copySrc;
    if (sel.selectedIndex < 0) sel.value = "";
  }

  const mode = editorMode(active);
  const named = isNew && !!active && !!active.改自;
  $("type").readOnly = named || mode === "lock";
  $("type-note").hidden = !named;
  $("copy-on").disabled = named || mode === "lock";
  $("copy-src").disabled = mode === "lock";

  const owner = $("owner");
  const ro = !!active && (active.动作 === "弃用" || active.动作 === "恢复");
  owner.disabled = !active || ro || mode !== "edit";
  ownerOptions(owner, active ? active.负责机器人 || "" : "", []);
}

function nodeName(n) {
  return (n.名 || "").trim() || "还没起名";
}
function nodePeople(n) {
  if (n.要主公定) return ["主公"];
  return (Array.isArray(n.人) ? n.人 : []).filter((p) => p && String(p).trim());
}
function nodeHasDeparted(n) {
  if (n.要主公定) return false;
  const people = nodePeople(n);
  return people.length > 0 && people.some((p) => !isOnDuty(p));
}
function capOk(v) {
  return v === "不设上限" || (Number.isInteger(v) && v >= 1);
}
function nodeLacks(n) {
  if (!(n.名 || "").trim() || !capOk(n.退回次数上限 === undefined ? 2 : n.退回次数上限)) return true;
  if (n.要主公定) return !(n.定什么 || "").trim();
  return !(n.工作内容 || "").trim() || nodePeople(n).length === 0 || !DECIDER_VALUES.includes(n.由谁定);
}

// 会卡死的排法（系 8.4）：填的时候就提示，也不让交
function orderIssues(nodes) {
  const out = [];
  (nodes || []).forEach((n, i) => {
    const k = i + 1;
    if (n.要主公定 && (i === 0 || nodes[i - 1].要主公定)) out.push(`第 ${k} 步要主公批准，前面要先有一步机器人做的步骤`);
    if (n.要主公定 && i === nodes.length - 1) out.push(`第 ${k} 步要主公批准，不能放在最后`);
    if (n.要主公定 && n.上线) out.push(`第 ${k} 步不能既要主公批准、又是上线`);
    if (n.上线 && i > 0 && nodes[i - 1].要主公定) {
      out.push(`第 ${k} 步是上线，它前一步不能是要主公批准的步骤（中间要有一步机器人做的）`);
    }
    if (n.上线 && i === 0) out.push("第 1 步不能是上线");
  });
  return out;
}

function renderTrack() {
  const track = $("track");
  const box = $("canvas");
  if (!box) return;
  const keep = track.scrollLeft;
  const active = activeItem();
  box.textContent = "";
  if (!PAGE || !active) {
    xs = [];
    box.style.width = "100%";
    return;
  }
  const editable = active.动作 === "新增" || active.动作 === "更新";
  const nodes = active.节点 || [];
  const n = nodes.length;
  const W = track.clientWidth || 900;
  const LOW = 162, HIGH = 72, EDGE = 92;
  let d = "";

  function plus(at, x, y) {
    if (!editable || editorMode(active) !== "edit") return;
    const b = el("button", { type: "button", className: "plus", id: "add" + at, textContent: "+" });
    const label = n === 0 ? "添加第 1 步" : at === n ? "在末尾添加节点" : `在第 ${at + 1} 步前面添加节点`;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.style.left = x + "px";
    b.style.top = y - 12 + "px";
    b.onclick = () => addNode(at);
    box.appendChild(b);
  }

  if (!n) {
    xs = [];
    box.style.width = "100%";
    plus(0, W / 2, LOW);
    box.appendChild(el("p", { className: "hint", textContent: editable ? "点加号添加第 1 步" : "没有步骤" }));
    track.scrollLeft = keep;
    return;
  }
  const step = n > 1 ? Math.max(112, Math.min(137, (W - EDGE * 2) / (n - 1))) : 137;
  const total = EDGE * 2 + (n - 1) * step;
  const off = Math.max(0, (W - total) / 2);
  const width = Math.max(W, total);
  box.style.width = width + "px";
  xs = nodes.map((_, i) => off + EDGE + i * step);
  const ys = nodes.map((nd) => (nd.由谁定 === "主公" || nd.由谁定 === "user" ? HIGH : LOW));
  d = `M${xs[0] - 54} ${ys[0]} L${xs[0]} ${ys[0]}`;
  for (let i = 1; i < n; i += 1) {
    if (ys[i] !== ys[i - 1]) d += ` L${xs[i - 1] + 40} ${ys[i - 1]} L${xs[i] - 40} ${ys[i]}`;
    d += ` L${xs[i]} ${ys[i]}`;
  }
  d += ` L${xs[n - 1] + 52} ${ys[n - 1]}`;
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  const path = document.createElementNS(NS, "path");
  svg.setAttribute("width", width);
  svg.setAttribute("height", 256);
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", d);
  svg.appendChild(path);
  box.appendChild(svg);

  const w = Math.min(104, step - 28);
  plus(0, xs[0] - 54, ys[0]);
  nodes.forEach((node, i) => {
    const x = xs[i], y = ys[i];
    const isUser = node.由谁定 === "主公" || node.由谁定 === "user";
    const departed = nodeHasDeparted(node);
    const fresh = freshNodes.has(node);
    const on = editable && i === selIndex;
    const bad = tried && (editable ? nodeLacks(node) : false);
    const b = el("button", {
      type: "button",
      id: "node" + i,
      textContent: String(i + 1),
      className:
        "node" +
        (isUser ? " user" : "") +
        (departed ? " departed" : "") +
        (fresh && !(node.名 || "").trim() ? " fresh" : "") +
        (on ? " sel" : "") +
        (bad ? " bad" : ""),
    });
    b.setAttribute(
      "aria-label",
      `第 ${i + 1} 步 ${nodeName(node)}${nodePeople(node).length ? " " + nodePeople(node).join("、") : ""}` +
        (node.要主公定 ? " 要主公批准" : "") +
        (isUser ? " 主公定" : "") +
        (departed ? " 有人离队或不在通讯录" : "") +
        (bad ? " 有漏填" : ""),
    );
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.style.left = x + "px";
    b.style.top = y - 20 + "px";
    if (editable) b.onclick = () => selectNode(i);
    box.appendChild(b);

    if (isUser) {
      const t = el("div", { className: "tag", textContent: "主公定" });
      t.style.left = x + "px";
      t.style.top = y - 48 + "px";
      box.appendChild(t);
    }
    const people = nodePeople(node);
    const lab = el("div", { className: "label" + (on ? " sel" : "") + (departed ? " departed" : ""), title: nodeName(node) }, [
      el("b", { textContent: nodeName(node) }),
      node.要主公定
        ? el("em", { className: "boss-tag", textContent: "要主公批准" })
        : el("span", { textContent: people.join("、") }),
    ]);
    lab.style.left = x + "px";
    lab.style.top = y + 30 + "px";
    lab.style.width = w + "px";
    if (editable) lab.onclick = () => selectNode(i);
    box.appendChild(lab);
    if (i < n - 1) plus(i + 1, (x + xs[i + 1]) / 2, (y + ys[i + 1]) / 2);
  });
  plus(n, xs[n - 1] + 52, ys[n - 1]);
  track.scrollLeft = keep;
}

function reveal() {
  const active = activeItem();
  if (!active) return;
  const i = selIndex;
  if (i < 0 || i >= xs.length) return;
  const t = $("track");
  if (xs[i] - 92 < t.scrollLeft) t.scrollLeft = Math.max(0, xs[i] - 92);
  else if (xs[i] + 92 > t.scrollLeft + t.clientWidth) t.scrollLeft = xs[i] + 92 - t.clientWidth;
}

function selectNode(i) {
  selIndex = i;
  renderEditor();
  refreshLight();
  reveal();
}

function addNode(at) {
  const active = activeItem();
  if (!active || (active.动作 !== "新增" && active.动作 !== "更新")) return;
  markTouched(active);
  const n = makeNode(null);
  active.节点.splice(at, 0, n);
  freshNodes.add(n);
  selIndex = at;
  statusMsg = "";
  markEdited();
  noticeMsg = "";
  saveDraft();
  renderEditor();
  refreshLight();
  const inp = $("f-name");
  if (inp) inp.focus();
}

function moveNode(delta) {
  const active = activeItem();
  if (!active) return;
  markTouched(active);
  const i = selIndex, j = i + delta;
  if (j < 0 || j >= active.节点.length) return;
  const a = active.节点;
  [a[i], a[j]] = [a[j], a[i]];
  selIndex = j;
  statusMsg = "";
  markEdited();
  noticeMsg = "";
  saveDraft();
  renderEditor();
  refreshLight();
}

function removeNode() {
  const active = activeItem();
  if (!active || !active.节点.length) return;
  markTouched(active);
  const i = selIndex;
  active.节点.splice(i, 1);
  selIndex = Math.max(0, Math.min(i, active.节点.length - 1));
  statusMsg = "";
  markEdited();
  noticeMsg = "";
  saveDraft();
  renderEditor();
  refreshLight();
}

function inputGroup(labelText, id, input, errId) {
  return el("div", { className: "field" }, [
    el("label", { htmlFor: id, textContent: labelText }),
    input,
    errId ? el("p", { className: "err", id: errId }) : null,
  ]);
}

function renderEditor() {
  renderEditorBody();
  const mode = editorMode(activeItem());
  if (mode !== "lock") return;
  const box = $("editor");
  box.querySelectorAll("input, textarea, select, button").forEach((c) => {
    c.disabled = true;
  });
  box.insertBefore(el("p", { className: "lock-note", textContent: "这个流程审核中，处理完再改；想现在改，跟萧何说" }), box.firstChild);
}

function renderEditorBody() {
  const box = $("editor");
  box.textContent = "";
  const active = activeItem();
  if (!PAGE || !active) {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  if (editorMode(active) === "unpassed") {
    box.appendChild(el("p", { id: "unpassed-note", textContent: "这一版没通过，见上面“没处理完的”" }));
    return;
  }

  if (active.动作 === "弃用" || active.动作 === "恢复") {
    const base = pageFlow(active.类型);
    const head = el("div", { className: "ehead" }, [el("h2", { id: "etitle", textContent: active.类型 || "" })]);
    box.appendChild(head);
    const ro = el("div", { className: "readonly-box" });
    if (active.动作 === "弃用") {
      ro.appendChild(el("p", { textContent: "流程只能看不能改。弃用后不能再用它新开工。" }));
      ro.appendChild(el("p", { textContent: "在做的照旧做完。" }));
      ro.appendChild(el("p", { className: "sub", textContent: "有几件工作项正在用它，由萧何在对话里告诉主公。" }));
    } else {
      const ver = base ? base.版本 : "";
      const dt = base && base.弃用时间 ? base.弃用时间 : "（没有记录）";
      ro.appendChild(el("p", { id: "restore-info", textContent: `最后一版：第 ${ver} 版；弃用时间：${dt}` }));
      const off = nodeDepartedNames(base);
      if (off.length) ro.appendChild(el("p", { className: "bad-text", textContent: restoreBlocked(off) }));
    }
    const reason = el("textarea", { id: "f-reason", value: active.原因 || "", style: { height: "78px", width: "100%" } });
    reason.oninput = () => {
      markTouched(active);
      active.原因 = reason.value;
      statusMsg = "";
      markEdited();
      noticeMsg = "";
      refreshLight();
    };
    ro.appendChild(el("div", { style: { marginTop: "14px" } }, [
      el("label", { htmlFor: "f-reason", textContent: "原因", style: { fontWeight: "600", display: "block", marginBottom: "8px" } }),
      reason,
      el("p", { className: "err", id: "e-f-reason" }),
    ]));
    box.appendChild(ro);
    return;
  }

  const nodes = active.节点 || [];
  if (!nodes.length) {
    box.appendChild(
      el("div", { className: "ehead" }, [el("h2", { id: "etitle", textContent: active.类型 || (active.动作 === "新增" ? "新增类型" : "更新") })]),
    );
    box.appendChild(el("p", { className: "sub", textContent: "点轨道上的加号添加第 1 步。" }));
    return;
  }
  if (selIndex < 0 || selIndex >= nodes.length) selIndex = 0;
  const n = nodes[selIndex];
  const name = el("input", { type: "text", id: "f-name", value: n.名 || "", autocomplete: "off" });
  const content = el("textarea", { id: "f-content", value: n.工作内容 || "" });
  const boss = el("input", { type: "checkbox", id: "f-boss", checked: !!n.要主公定 });
  const what = el("input", { type: "text", id: "f-what", value: n.定什么 || "", autocomplete: "off" });
  const live = el("input", { type: "checkbox", id: "f-live", checked: !!n.上线 });
  const noCap = el("input", { type: "checkbox", id: "f-nocap", checked: n.退回次数上限 === "不设上限" });
  const cap = el("input", {
    type: "number", id: "f-cap", min: "1", step: "1",
    value: n.退回次数上限 === "不设上限" ? "" : String(n.退回次数上限 === undefined ? 2 : n.退回次数上限),
    disabled: n.退回次数上限 === "不设上限",
  });
  function edited() {
    markTouched(active);
    statusMsg = "";
    markEdited();
    noticeMsg = "";
  }
  boss.onchange = () => {
    edited();
    n.要主公定 = boss.checked;
    saveDraft();
    renderAll();
    $("f-boss").focus();
  };
  what.oninput = () => {
    edited();
    n.定什么 = what.value;
    refreshLight();
  };
  live.onchange = () => {
    edited();
    n.上线 = live.checked;
    refreshLight();
  };
  cap.oninput = () => {
    edited();
    const v = cap.value.trim();
    n.退回次数上限 = /^[0-9]{1,6}$/.test(v) && Number(v) >= 1 ? Number(v) : v;
    refreshLight();
  };
  noCap.onchange = () => {
    edited();
    n.退回次数上限 = noCap.checked ? "不设上限" : 2;
    cap.disabled = noCap.checked;
    cap.value = noCap.checked ? "" : "2";
    refreshLight();
  };
  const bot = el("select", { id: "f-bot" });
  if (n.要主公定) {
    bot.appendChild(el("option", { value: "主公", textContent: "主公" }));
    bot.disabled = true;
  } else {
    ownerOptions(bot, nodePeople(n)[0] || "", nodePeople(n));
  }
  const notify = el("input", { type: "checkbox", id: "f-notify", checked: !!n.做完后通知负责机器人 });
  notify.setAttribute("role", "switch");
  const radios = el("div", { className: "radios" });
  DECIDER_VALUES.forEach((v) => {
    const r = el("input", { type: "radio", name: "who", value: v, checked: n.由谁定 === v });
    r.onchange = () => {
      markTouched(active);
      n.由谁定 = v;
      statusMsg = "";
      markEdited();
      noticeMsg = "";
      refreshLight();
    };
    radios.appendChild(el("label", {}, [r, el("span", { textContent: v })]));
  });
  const fieldset = el("fieldset", { id: "f-decider" }, [
    el("legend", { textContent: "出现待确认问题时由谁定" }),
    radios,
  ]);

  name.oninput = () => {
    markTouched(active);
    n.名 = name.value;
    freshNodes.delete(n);
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    const t = $("etitle");
    if (t) t.textContent = `第 ${selIndex + 1} 步 ${nodeName(n)}`;
    refreshLight();
  };
  content.oninput = () => {
    markTouched(active);
    n.工作内容 = content.value;
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    refreshLight();
  };
  bot.onchange = () => {
    markTouched(active);
    n.人 = bot.value ? [bot.value] : [];
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    refreshLight();
  };
  notify.onchange = () => {
    markTouched(active);
    n.做完后通知负责机器人 = notify.checked;
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    refreshLight();
  };

  function headBtn(id, text, fn, disabled) {
    const b = el("button", { type: "button", id, textContent: text });
    b.disabled = !!disabled;
    b.onclick = fn;
    return b;
  }
  const head = el("div", { className: "ehead" }, [
    el("h2", { id: "etitle", textContent: `第 ${selIndex + 1} 步 ${nodeName(n)}` }),
    headBtn("up", "前移", () => moveNode(-1), selIndex === 0),
    headBtn("down", "后移", () => moveNode(1), selIndex === nodes.length - 1),
    headBtn("del", "删除", removeNode, false),
  ]);

  const check = (input, text) => el("label", { className: "check gap", htmlFor: input.id }, [input, el("span", { textContent: text })]);
  const isBoss = !!n.要主公定;
  box.appendChild(head);
  box.appendChild(
    el("div", { className: "cols" }, [
      el("div", {}, [
        inputGroup("节点名称", "f-name", name, "e-f-name"),
        isBoss ? inputGroup("定什么", "f-what", what, "e-f-what") : inputGroup("工作内容", "f-content", content, "e-f-content"),
      ]),
      el("div", {}, [
        inputGroup("对应机器人", "f-bot", bot, "e-f-bot"),
        check(boss, "这一步要主公批准"),
        check(live, "这一步是上线"),
        el("div", { className: "field gap" }, [
          el("label", { htmlFor: "f-cap", textContent: "退回次数上限" }),
          el("div", { className: "caprow" }, [cap, check(noCap, "不设上限")]),
          el("p", { className: "err", id: "e-f-cap" }),
        ]),
        ...(isBoss
          ? []
          : [
              el("label", { className: "switch gap", htmlFor: "f-notify" }, [
                el("span", { textContent: "做完后通知负责机器人" }),
                notify,
              ]),
              el("p", { className: "sub", textContent: "这个节点做完时，要不要通知这条流程的负责机器人。" }),
              el("p", { className: "sub", textContent: "停下来等用户确认时也会通知（通知不到就转萧何），不受这里影响。" }),
              fieldset,
              el("p", { className: "err", id: "e-f-decider" }),
            ]),
      ]),
    ]),
  );
}

// 恢复用：按现有通讯录状态，离队和暂停都算不能恢复
function nodeDepartedNames(flow) {
  const names = [];
  if (!flow) return names;
  const off = (p) => !(robotRow(p) && robotRow(p).状态 === "在岗");
  if (flow.负责机器人 && off(flow.负责机器人)) names.push(flow.负责机器人);
  (flow.节点 || []).forEach((n) => {
    if (n.要主公定) return;
    nodePeople(n).forEach((p) => {
      if (off(p)) names.push(p);
    });
  });
  return [...new Set(names)];
}
function restoreBlocked(names) {
  return `里面有机器人离队或暂停（${names.join("、")}）：请复制成新类型，换掉机器人再交`;
}
function itemDepartedNames(item) {
  const names = [];
  if (item.负责机器人 && !isOnDuty(item.负责机器人)) names.push(item.负责机器人);
  (item.节点 || []).forEach((n) => {
    if (n.要主公定) return;
    nodePeople(n).forEach((p) => {
      if (!isOnDuty(p)) names.push(p);
    });
  });
  return [...new Set(names)];
}

function findNameClash(item, includeBatch) {
  const n = normName(item.类型 || "");
  if (!n) return null;
  const existing = flows().find((f) => normName(f.类型) === n);
  if (existing) return { kind: existing.状态 === "弃用" ? "deprecated" : "active", name: existing.类型 };
  // “改自”指的那一版不算；同名的新增没通过时，这一项就是接着改它
  const busy = reviewing().find(
    (r) =>
      normName(String(r.类型)) === n &&
      !sameRef(item.改自, r) &&
      !(r.结果 === "未通过" && r.动作 === "新增" && item.动作 === "新增"),
  );
  if (busy) return { kind: "busy", name: busy.类型 };
  if (includeBatch) {
    const other = draft.items.find((x) => x.key !== item.key && x.动作 === "新增" && x.类型 && normName(x.类型) === n);
    if (other) return { kind: "batch", name: other.类型 };
  }
  return null;
}

function nameClashMessage(item, clash, short) {
  if (!clash) return "";
  const mine = item.类型 || "";
  if (clash.kind === "deprecated") {
    return short
      ? `名称和已弃用的“${clash.name}”重了，请改用“恢复”`
      : `类型“${mine}”：名称和已弃用的“${clash.name}”重了，请改用“恢复”`;
  }
  const where = clash.kind === "active" ? "在用的" : clash.kind === "busy" ? "在办的变更里的" : "本批另一个新增的";
  return short
    ? `名称和${where}“${clash.name}”重了，请换一个名称`
    : `类型“${mine}”：名称和${where}“${clash.name}”重了，请换一个名称`;
}

function flowForItem(item) {
  if (item.动作 === "新增") {
    if (item.复制自 && item.复制自.类型) return pageFlow(item.复制自.类型);
    return null;
  }
  return pageFlow(item.类型);
}

function computeOne(item) {
  const action = item.动作;
  const type = item.类型 || "";
  const base = flowForItem(item);
  let text = "";
  let error = "";
  let input = null;
  if (action === "放弃") return { item, text: `${type}｜放弃没通过的那一版`, error: "", visible: true, base };
  const newFlow = () => ({ 负责机器人: item.负责机器人 || "", 节点: (item.节点 || []).map(nodeForSubmit) });
  if (action === "新增") {
    input = {
      动作: "新增",
      类型: type,
      底版: item.复制自 ? base : null,
      新版: newFlow(),
      复制自: item.复制自 ? { 类型: item.复制自.类型, 版本: item.复制自.版本 } : null,
      原因: null,
    };
    if (item.复制自 && !base) error = "找不到复制来源流程";
  } else if (action === "更新") {
    input = { 动作: "更新", 类型: type, 底版: base, 新版: newFlow(), 复制自: null, 原因: null };
    if (!base) error = "找不到底版流程";
  } else if (action === "弃用") {
    input = { 动作: "弃用", 类型: type, 底版: base, 新版: null, 复制自: null, 原因: item.原因 || "" };
    if (!base) error = "找不到这个流程";
  } else if (action === "恢复") {
    input = { 动作: "恢复", 类型: type, 底版: base, 新版: null, 复制自: null, 原因: null };
    if (!base) error = "找不到这个流程";
  }
  if (!error) {
    try {
      text = String(window.flowDiff(input) ?? "");
    } catch (e) {
      error = e && e.message ? e.message : String(e);
    }
  }
  if (action === "更新" && base && base.版本 === item.底版版本 && !error) item.无改 = text === "";
  let visible;
  if (action === "更新") visible = !!error || text !== "" || (!!base && base.版本 !== item.底版版本 && !item.无改);
  else if (action === "新增") {
    if (error || item.复制自) visible = true;
    else visible = !!(String(item.类型 || "").trim() || (item.节点 || []).length || item.负责机器人);
  } else visible = true;
  return { item, text, error, visible, base };
}

function computeAll() {
  if (!draft || !PAGE) return [];
  return draft.items
    .filter((i) => !i._temp)
    .map(computeOne)
    .filter((c) => c.visible)
    .map((c) => ({ ...c, ...statusOf(c.item) }));
}
// 能交的
function sendable() {
  return computeAll().filter((c) => !c.block);
}

function checkControlChars(s) {
  return /[\u0000-\u001f\u007f-\u009f]/.test(String(s));
}
function checkTypeName(item, prefix, issues) {
  const type = item.类型 || "";
  if (!type.trim()) {
    issues.push(`${prefix}：请填写“工作项类型”`);
    return false;
  }
  if (type !== type.trim()) issues.push(`${prefix}：类型名称首尾不能有空格`);
  if (checkControlChars(type)) issues.push(`${prefix}：类型名称里有换行或控制字符`);
  if (/[\/\\]/.test(type) || type.startsWith(".") || type.includes("..")) {
    issues.push(`${prefix}：类型名称不能以点开头、不能带斜杠或“..”`);
  }
  try {
    if (new TextEncoder().encode(type).length > 150) issues.push(`${prefix}：类型名称太长了`);
  } catch {
    // 忽略
  }
  const clash = findNameClash(item, true);
  if (clash) issues.push(nameClashMessage(item, clash, false));
  return true;
}

function validateEditable(item, prefix, issues) {
  if (!item.负责机器人) issues.push(`${prefix}：请选择“负责机器人”`);
  else if (!canServe(item.负责机器人)) issues.push(`${prefix}：负责机器人“${item.负责机器人}”已离队或不在通讯录，请换人`);
  const nodes = item.节点 || [];
  if (!nodes.length) {
    issues.push(`${prefix}：请至少添加一个步骤`);
    return;
  }
  nodes.forEach((n, i) => {
    const np = `${prefix}第 ${i + 1} 步：`;
    const name = n.名 || "";
    if (!name.trim()) issues.push(`${np}请填写“节点名称”`);
    else if (checkControlChars(name)) issues.push(`${np}节点名称里有换行或控制字符`);
    if (!capOk(n.退回次数上限 === undefined ? 2 : n.退回次数上限)) {
      issues.push(`${np}“退回次数上限”要填正整数，或勾“不设上限”`);
    }
    if (n.要主公定) {
      if (!(n.定什么 || "").trim()) issues.push(`${np}请填写“定什么”`);
      return;
    }
    if (!(n.工作内容 || "").trim()) issues.push(`${np}请填写“工作内容”`);
    const people = nodePeople(n);
    if (!people.length) issues.push(`${np}请选择“对应机器人”`);
    else {
      const bad = people.filter((p) => !isOnDuty(p));
      bad.forEach((p) => issues.push(`${np}“${p}”已离队或不在通讯录，请换人`));
    }
    if (!DECIDER_VALUES.includes(n.由谁定)) issues.push(`${np}请选择“出现待确认问题时由谁定”`);
  });
  orderIssues(nodes).forEach((t) => issues.push(`${prefix}：${t}`));
}

function collectIssues(visible) {
  const issues = [];
  if (!visible.length) {
    issues.push("还没有要交的变更");
    return issues;
  }
  visible.forEach((c) => {
    const item = c.item;
    if (item.动作 === "放弃") return;
    const shownType = String(item.类型 || "").trim() ? item.类型 : "（未填类型）";
    const prefix = `类型“${shownType}”`;
    if (c.error) {
      issues.push(`${prefix}：算不出“本次变更”（${c.error}），请检查填写内容`);
      return;
    }
    if (item.动作 === "新增") {
      checkTypeName(item, prefix, issues);
      if (item.复制自) {
        const src = pageFlow(item.复制自.类型);
        if (!src) issues.push(`${prefix}：找不到复制来源“${item.复制自.类型}”`);
      }
      validateEditable(item, prefix, issues);
    } else if (item.动作 === "更新") {
      const base = pageFlow(item.类型);
      if (!base) issues.push(`${prefix}：找不到这个流程`);
      else if (item.底版版本 !== base.版本) issues.push(`${prefix}：底版版本不是最新版，请刷新页面后重新填写`);
      validateEditable(item, prefix, issues);
    } else if (item.动作 === "弃用") {
      const base = pageFlow(item.类型);
      if (!base) issues.push(`${prefix}：找不到这个流程`);
      else {
        if (item.底版版本 !== base.版本) issues.push(`${prefix}：底版版本不是最新版，请刷新页面后重新填写`);
        if (base.状态 !== "在用") issues.push(`${prefix}：它已经弃用了`);
      }
      if (!String(item.原因 || "").trim()) issues.push(`${prefix}：请填写“原因”`);
    } else if (item.动作 === "恢复") {
      const base = pageFlow(item.类型);
      if (!base) issues.push(`${prefix}：找不到这个流程`);
      else {
        if (item.底版版本 !== base.版本) issues.push(`${prefix}：底版版本不是最新版，请刷新页面后重新填写`);
        if (base.状态 !== "弃用") issues.push(`${prefix}：它没有弃用`);
        const off = nodeDepartedNames(base);
        if (off.length) issues.push(`${prefix}：${restoreBlocked(off)}`);
      }
      if (!String(item.原因 || "").trim()) issues.push(`${prefix}：请填写“原因”`);
    }
  });
  return [...new Set(issues)];
}

function liveHint() {
  const item = activeItem();
  if (!item || !PAGE || editorMode(item) !== "edit") return "";
  if (item.动作 === "新增" && String(item.类型 || "").trim()) {
    const clash = findNameClash(item, true);
    if (clash) return nameClashMessage(item, clash, true);
  }
  if (item.动作 === "恢复") {
    const base = pageFlow(item.类型);
    const departed = nodeDepartedNames(base);
    if (departed.length) return restoreBlocked(departed);
  }
  if (item.动作 === "新增" || item.动作 === "更新") {
    const people = itemDepartedNames(item);
    if (people.length) {
      return item.动作 === "新增" && item.复制自
        ? `来源里有人离队或不在通讯录（${people.join("、")}），请换人后才能交。`
        : `有人离队或不在通讯录（${people.join("、")}），请换人后才能交。`;
    }
    const stuck = orderIssues(item.节点);
    if (stuck.length) return stuck.join("；");
  }
  return "";
}

function updateFieldErrors(visible, issues) {
  const ids = ["e-f-name", "e-f-content", "e-f-bot", "e-f-decider", "e-f-reason", "e-f-what", "e-f-cap"];
  ids.forEach((id) => {
    const p = $(id);
    if (p) p.textContent = "";
  });
  ["f-name", "f-content", "f-bot", "f-decider", "f-reason", "f-what", "f-cap"].forEach((id) => {
    const f = $(id);
    if (f) {
      f.removeAttribute("aria-invalid");
      f.removeAttribute("aria-describedby");
    }
  });
  const item = activeItem();
  if (!item || !tried) return;
  const shownType = String(item.类型 || "").trim() ? item.类型 : "（未填类型）";
  const prefix = `类型“${shownType}”`;
  if (item.动作 === "弃用" || item.动作 === "恢复") {
    if (issues.some((s) => s === `${prefix}：请填写“原因”`)) {
      const f = $("f-reason"), p = $("e-f-reason");
      if (f && p) {
        f.setAttribute("aria-invalid", "true");
        f.setAttribute("aria-describedby", "e-f-reason");
        p.textContent = "请填写“原因”";
      }
    }
    return;
  }
  const nodes = item.节点 || [];
  if (!nodes.length) return;
  const np = `${prefix}第 ${selIndex + 1} 步：`;
  const mine = issues.filter((s) => s.startsWith(np));
  if (!mine.length) return;
  function mark(field, errId, match) {
    const f = $(field), p = $(errId);
    if (!f || !p) return;
    const msg = mine.find((s) => match.test(s));
    if (msg) {
      f.setAttribute("aria-invalid", "true");
      f.setAttribute("aria-describedby", errId);
      p.textContent = msg.slice(np.length);
    }
  }
  mark("f-name", "e-f-name", /节点名称/);
  mark("f-content", "e-f-content", /工作内容/);
  mark("f-bot", "e-f-bot", /对应机器人|离队|通讯录/);
  mark("f-decider", "e-f-decider", /由谁定/);
  mark("f-what", "e-f-what", /定什么/);
  mark("f-cap", "e-f-cap", /退回次数上限/);
}

function renderStatus() {
  const visible = sendable();
  const count = visible.length;
  $("submit").textContent = `交给萧何审核（${count} 项）`;
  $("submit").disabled = !PAGE;
  let statusText = statusMsg;
  if (!statusText && !fetchError) {
    if (!pageDirty && STATE && STATE.submit_state === "已交") {
      statusText = "上次已交给萧何，还没取走；再改再交，以最后一次为准";
    } else if (!pageDirty && STATE && STATE.submit_state === "已取走") {
      statusText = "萧何已经取走，请跟他说一声";
    } else if (count) {
      statusText = "还没交给萧何";
    }
  }
  $("status").textContent = statusText;
  $("notice").textContent = noticeMsg || fetchError || (!PAGE ? "还没有页面内容，请萧何先运行“准备页面”。" : "");
  $("hint").textContent = liveHint();
  if (tried) {
    const issues = collectIssues(visible);
    $("e-all").textContent = issues.length
      ? `还不能交，有 ${issues.length} 处没填或不对：${issues.join("；")}`
      : "";
    updateFieldErrors(visible, issues);
  } else {
    $("e-all").textContent = "";
    updateFieldErrors([], []);
  }
}

function chooseActiveAfterRemoval() {
  const rest = draft ? draft.items.filter((i) => i.动作 !== "放弃") : [];
  if (!rest.length) {
    if (draft && draft.action === "新增") {
      const item = blankNewItem();
      draft.items.push(item);
      draft.activeKey = item.key;
      draft.copyOn = false;
      draft.copySrc = "";
    } else if (draft && draft.action === "更新") {
      draft.activeKey = null;
      ensureActiveForDraft();
    } else if (draft) {
      draft.activeKey = null;
      draft.copyOn = false;
      draft.copySrc = "";
    }
    return;
  }
  let next = rest.slice().reverse().find((i) => i.动作 === draft.action);
  if (!next) next = rest[rest.length - 1];
  draft.action = next.动作;
  if (next.动作 === "新增") {
    draft.copyOn = !!next.复制自;
    draft.copySrc = next.复制自 ? next.复制自.类型 : "";
  } else {
    draft.copyOn = false;
    draft.copySrc = "";
  }
  draft.activeKey = next.key;
}

function renderChanges() {
  const box = $("changes");
  box.textContent = "";
  const visible = computeAll();
  if (!visible.length) {
    box.appendChild(el("p", { className: "empty", textContent: "还没有变更" }));
    return;
  }
  visible.forEach((c) => {
    const item = c.item;
    const main = el("div", { className: "change-main" });
    if (c.error) {
      main.appendChild(el("div", { className: "change-head bad-text", textContent: `类型“${item.类型 || "（未填类型）"}”` }));
      main.appendChild(el("div", { className: "change-line bad-text", textContent: `算不出本次变更：${c.error}` }));
    } else {
      renderChangeText(main, c.text);
    }
    (c.notes || []).forEach((t) => main.appendChild(el("div", { className: "change-note", textContent: t })));
    const openBtn = el("button", { type: "button", className: "change-open", textContent: "点回去继续改" });
    openBtn.onclick = () => {
      openItem(item);
      selIndex = 0;
      statusMsg = "";
      noticeMsg = "";
      saveDraft();
      renderAll();
    };
    if (item.动作 !== "放弃") main.appendChild(openBtn);
    const undo = el("button", { type: "button", className: "change-undo", textContent: "撤销这一项" });
    undo.onclick = () => {
      const wasActive = draft.activeKey === item.key;
      draft.items = draft.items.filter((x) => x.key !== item.key);
      if (wasActive || !draft.items.some((x) => x.key === draft.activeKey)) {
        draft.activeKey = null;
        chooseActiveAfterRemoval();
      }
      selIndex = 0;
      statusMsg = "";
      markEdited();
      noticeMsg = "";
      saveDraft();
      renderAll();
    };
    const wrap = el("div", { className: "change-item", dataset: { key: item.key } }, [main, undo]);
    box.appendChild(wrap);
  });
}

function renderChangeText(container, text) {
  const lines = String(text).split("\n");
  if (!lines.length) return;
  container.appendChild(el("div", { className: "change-head", textContent: lines[0] }));
  let i = 1;
  while (i < lines.length) {
    const line = lines[i];
    if (/工作内容已改$/.test(line)) {
      const parts = [];
      i += 1;
      while (i < lines.length && /^\s/.test(lines[i])) {
        parts.push(lines[i]);
        i += 1;
      }
      const det = el("details", {}, [el("summary", { textContent: line }), el("pre", { textContent: parts.join("\n") })]);
      container.appendChild(det);
    } else {
      container.appendChild(el("div", { className: "change-line", textContent: line }));
      i += 1;
    }
  }
}

function renderAll() {
  renderPending();
  renderTop();
  renderTrack();
  renderEditor();
  renderChanges();
  renderStatus();
}

function refreshLight() {
  saveDraft();
  renderTrack();
  renderChanges();
  renderStatus();
}

function localIso(d) {
  const pad = (n) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
  );
}

function buildSubmitItem(c) {
  const x = buildContent(c.item);
  if (c.item.动作 !== "放弃") x.本次变更 = c.text;
  return x;
}

async function getJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

// 网站那份里的项和本机草稿按什么对：动作＋类型
function siteKey(x) {
  return `${x.动作}|${x.类型}`;
}
// 网站上有一份没取走的提交：按动作＋类型并进本机草稿（系 5.4、详设 5.6）
// 返回要原样带进这次提交的项（本机那份改过但不能交，草稿不动）
function mergeSubmission(sub) {
  saveDraft();
  const mineLast = sub.提交编号 === draft.上次提交编号;
  const held = new Set(draft.items.filter((i) => i.动作 === "放弃").map((i) => i.类型));
  const sentUnchanged = (i) => !!i.已交 && !editedSinceSent(i);
  const carried = [];
  (sub.项 || []).forEach((x) => {
    if (x.动作 !== "放弃" && held.has(x.类型)) return;
    // 上次替别的电脑原样带过的，不算自己交的
    const fromOther = !mineLast || (draft.代带 || []).includes(siteKey(x));
    // 已有流程一个流程只收一项：别的动作也算本机对得上的
    const single = x.动作 !== "新增" && x.动作 !== "放弃";
    const locals = draft.items.filter(
      (i) =>
        !i._temp &&
        i.类型 === x.类型 &&
        (i.动作 === x.动作 || (fromOther && single && i.动作 !== "新增" && i.动作 !== "放弃")),
    );
    const same = locals.find((i) => i.动作 === x.动作);
    if (fromOther) {
      // 打开看过没变更、交后没改的，都不算本机改过
      const edited = locals.filter((i) => !sentUnchanged(i) && computeOne(i).visible);
      if (edited.some((i) => !statusOf(i).block)) return; // 用本机的
      if (edited.length) {
        carried.push(x);
        return;
      }
    } else if (!same || !sentUnchanged(same)) {
      return; // 自己撤掉、改名、换了动作，或交后又改过
    }
    const item = itemFromContent(x, x.改自 || null);
    if (same && locals.length === 1 && sameContent(buildContent(same), buildContent(item))) return;
    item.已交 = { 提交编号: sub.提交编号, 内容: buildContent(item) };
    if (same) item.key = same.key;
    const at = draft.items.indexOf(same || locals[0]);
    if (at >= 0) draft.items[at] = item;
    else draft.items.push(item);
    draft.items = draft.items.filter(
      (i) => i === item || (!locals.includes(i) && !(i._temp && mergeKey(i) === mergeKey(item))),
    );
  });
  saveDraft();
  keepActive();
  renderAll();
  return carried;
}

async function reloadPage() {
  applyState(await getJson("/api/page"));
  if (!PAGE) return;
  reconcileDraft();
  draft.items = draft.items.filter((i) => !i._temp);
  draft.activeKey = draft.items.some((i) => i.key === draft.activeKey) ? draft.activeKey : null;
  keepActive();
  saveDraft();
  selIndex = 0;
  renderAll();
}

function stopSubmit(message) {
  statusMsg = "";
  noticeMsg = message;
  renderStatus();
}

// 有漏填或没有可交的：打开提示，返回 false
function checkBeforeSubmit() {
  tried = true;
  const issues = collectIssues(sendable());
  if (issues.length) statusMsg = "";
  renderStatus();
  return !issues.length;
}

async function onSubmit(ev) {
  ev.preventDefault();
  if (!PAGE || busy) return;
  busy = true;
  try {
    await submitDraft();
  } catch (e) {
    stopSubmit("连不上网站，请稍后再试。");
  } finally {
    busy = false;
  }
}

async function submitDraft() {
  saveDraft();
  noticeMsg = "";
  renderStatus();
  if (!sendable().length) {
    const state = await getJson("/api/page");
    if (state.submit_state === "已交" && state.submit_id === draft.上次提交编号) {
      tried = false;
      renderStatus();
      stopSubmit("想把已经交的全部撤回，请跟萧何说");
      return;
    }
  }
  if (!checkBeforeSubmit()) return;
  statusMsg = "正在交给萧何…";
  noticeMsg = "";
  renderStatus();
  // 409“有未取提交”：说明读完又有人交了，重新读、合并，再试一次
  for (let round = 0; round < 2; round += 1) {
    const state = await getJson("/api/page");
    let pending = null;
    if (state.submit_state === "已交") {
      const got = await getJson("/api/submission");
      pending = got && got.submission;
    }
    const carried = pending ? mergeSubmission(pending) : [];
    if (!checkBeforeSubmit()) return;
    // 接着改没通过的那一版：带上“改自”
    sendable().forEach(({ item }) => {
      const r = item.动作 === "放弃" ? null : reviewOf(item.类型);
      if (r && r.结果 === "未通过" && (r.动作 === "新增") === (item.动作 === "新增")) item.改自 = refOf(r);
    });
    const going = sendable();
    const payload = {
      页面编号: PAGE.页面编号,
      提交编号: "s-" + Date.now(),
      提交时间: localIso(new Date()),
      替换提交编号: pending ? pending.提交编号 : null,
      项: going.map(buildSubmitItem).concat(carried),
    };
    const res = await fetch("/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status === 200 && data.ok) {
      going.forEach((c) => {
        c.item.已交 = { 提交编号: payload.提交编号, 内容: buildContent(c.item) };
      });
      saveDraft(payload.提交编号, carried.map(siteKey));
      tried = false;
      pageDirty = false;
      if (STATE) STATE.submit_state = "已交";
      statusMsg = "已交给萧何，还没生效。请回到对话里跟萧何说一声";
      noticeMsg = "";
      renderAll();
      return;
    }
    if (res.status === 409 && data.reason === "有未取提交") continue;
    if (res.status === 409 && data.reason === "已取走") {
      if (STATE) STATE.submit_state = "已取走";
      stopSubmit("萧何已经取走，请跟他说一声");
    } else if (res.status === 409 && data.reason === "旧页面") {
      tried = false;
      statusMsg = "";
      await reloadPage();
      stopSubmit("页面内容已更新，草稿已按新内容核对过，请看一下再点一次提交。");
    } else {
      stopSubmit("没有交给萧何：" + (data.error || `HTTP ${res.status}`));
    }
    return;
  }
  stopSubmit("网站上刚又有一份提交，请再点一次提交。");
}

function bind() {
  $("form").addEventListener("submit", onSubmit);
  document.querySelectorAll(".act").forEach((b) => {
    b.addEventListener("click", () => setActive(b.dataset.action, true));
  });
  window.addEventListener("storage", (e) => {
    if (e.key !== DRAFT_KEY || !draft) return;
    mergeStored(readStored());
    keepActive();
    renderAll();
  });
  $("pick").onchange = function () {
    if (!draft || draft.action === "新增") return;
    const type = this.value;
    if (!type) {
      pruneTemp();
      draft.activeKey = null;
      renderAll();
      return;
    }
    draft.items = draft.items.filter((i) => !(i._temp && i.动作 === draft.action));
    // 审核中、没通过还没接着改的，只打开看，不动草稿
    const r = reviewOf(type);
    if (r && (r.结果 === "待审" || !continued(r))) {
      const view = existingItem(draft.action, type, { temp: true });
      draft.activeKey = view ? view.key : null;
      selIndex = 0;
      statusMsg = "";
      noticeMsg = "";
      saveDraft();
      renderAll();
      return;
    }
    if (draft.action === "弃用" || draft.action === "恢复") {
      draft.items = draft.items.filter((i) => !(i.动作 === draft.action && i.类型 !== type && !String(i.原因 || "").trim()));
    }
    const item = existingItem(draft.action, type, { filled: true });
    if (item) markTouched(item);
    draft.activeKey = item ? item.key : null;
    selIndex = 0;
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    saveDraft();
    renderAll();
  };
  $("type").oninput = function () {
    const active = activeItem();
    if (!active || active.动作 !== "新增") return;
    markTouched(active);
    active.类型 = this.value;
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    refreshLight();
  };
  $("copy-on").onchange = function () {
    const active = activeItem();
    if (!active || active.动作 !== "新增") return;
    if (this.checked) {
      draft.copyOn = true;
      const first = flows()[0];
      if (first) {
        copyOptions($("copy-src"));
        applyCopySource(first);
      } else {
        draft.copyOn = false;
        renderAll();
      }
    } else {
      draft.copyOn = false;
      draft.copySrc = "";
      if (active.复制自) {
        draft.items = draft.items.filter((x) => x.key !== active.key);
        const item = blankNewItem();
        draft.items.push(item);
        draft.activeKey = item.key;
      }
      selIndex = 0;
      statusMsg = "";
      markEdited();
      noticeMsg = "";
      saveDraft();
      renderAll();
    }
  };
  $("copy-src").onchange = function () {
    if (!draft || draft.action !== "新增") return;
    const src = pageFlow(this.value);
    if (!src) return;
    applyCopySource(src);
  };
  $("owner").onchange = function () {
    const active = activeItem();
    if (!active) return;
    markTouched(active);
    active.负责机器人 = this.value;
    statusMsg = "";
    markEdited();
    noticeMsg = "";
    refreshLight();
  };
  window.addEventListener("resize", () => {
    if (!PAGE) return;
    renderTrack();
    reveal();
  });
}

function applyState(data) {
  STATE = data;
  PAGE = data && data.page ? data.page : null;
  if (!PAGE) return;
  if (!Array.isArray(PAGE.流程)) PAGE.流程 = [];
  if (!Array.isArray(PAGE.机器人)) PAGE.机器人 = [];
  if (!Array.isArray(PAGE.审核中)) PAGE.审核中 = [];
  if (!Array.isArray(PAGE.已收提交)) PAGE.已收提交 = [];
}

async function init() {
  bind();
  try {
    const res = await fetch("/api/page", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    applyState(data);
  } catch (e) {
    fetchError = "读不到页面内容，请稍后再试，或让萧何检查网站。";
    PAGE = null;
  }
  if (PAGE) restoreDraft();
  renderAll();
}

init();
