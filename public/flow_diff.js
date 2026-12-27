// 做什么：算流程的“本次变更”文字（系统设计第 6 节）。只有这一份实现。
// 怎么运行：页面用 <script> 加载后调用 window.flowDiff(输入)；本机 `node flow_diff.js`，标准输入传同样的 JSON。
//   输入 {"动作","类型","底版","新版","复制自","原因"}；输出一段文字，没有差别是空的。
// 谁负责：韩信。
function flowDiff(输入) {
  const { 动作, 类型, 底版, 新版, 复制自, 原因 } = 输入;
  // 换行和控制字符照 flow_lib.clean_text 处理：页面算的和取回清理后重算的才会逐字相同
  const clean = (s) => String(s == null ? '' : s)
    .replace(/\r\n|[\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/g, '\n')
    .replace(/[\x00-\x08\x0e-\x1b\x1f\x7f-\x9f]/g, '');
  const head = `${类型}｜${动作}`;
  if (动作 === '弃用') return `${head}｜原因：${clean(原因)}`;
  if (动作 === '恢复') {
    const 版本 = (底版 || 新版 || {}).版本;
    if (版本 == null) throw new Error('恢复缺版本号');
    return `${head}｜第 ${版本} 版`;
  }
  if (动作 !== '新增' && 动作 !== '更新') throw new Error(`不认识的动作：${动作}`);
  if (!新版 || !Array.isArray(新版.节点)) throw new Error('缺新版流程');
  if (动作 === '更新' && !底版) throw new Error('更新缺底版');
  if (复制自 && !底版) throw new Error('复制新增缺来源流程');

  const owner = (f) => clean(f.负责机器人);
  // “@负责人”给页面时换成负责机器人的名字（旧流程没有就留空），这里两边照同一写法比
  const 人 = (n, f) => (n.要主公定 ? '主公'
    : (n.人 || []).map((p) => clean(p === '@负责人' ? owner(f) : p)).filter(Boolean).join('、') || '（空）');
  // 旧流程没有“退回次数上限”，按 2
  const 上限 = (n) => clean(n.退回次数上限 == null ? 2 : n.退回次数上限);
  const 定什么 = (n) => (n.要主公定 ? clean(n.定什么) || '（空）' : '（空）');
  const 字段 = [
    ['名称', (n) => clean(n.名)],
    ['机器人', 人],
    ['做完后通知负责机器人', (n) => (n.做完后通知负责机器人 ? '是' : '否')],
    ['由谁定', (n) => clean(n.由谁定) || '（空）'],
    ['要主公批准', (n) => (n.要主公定 ? '是' : '否')],
    ['定什么', 定什么],
    ['这一步是上线', (n) => (n.上线 ? '是' : '否')],
    ['退回次数上限', 上限],
  ];
  // 提交内容里的节点没有“号”，就按在新版里的顺序
  const 号 = (n, i) => clean(n.号 || i + 1);
  const describe = (n, i) => (n.要主公定
    ? `第 ${号(n, i)} 步 ${clean(n.名)}（要主公批准；定什么：${定什么(n)}；退回次数上限：${上限(n)}）`
    : `第 ${号(n, i)} 步 ${clean(n.名)}（机器人：${人(n, 新版)}；由谁定：${clean(n.由谁定) || '（空）'}；`
      + `做完后通知负责机器人：${n.做完后通知负责机器人 ? '是' : '否'}；这一步是上线：${n.上线 ? '是' : '否'}；`
      + `退回次数上限：${上限(n)}）`);
  const lines = [];

  if (!底版) {
    lines.push(`负责机器人：${owner(新版) || '（空）'}`);
    新版.节点.forEach((n, i) => lines.push(describe(n, i)));
    return [head, ...lines].join('\n');
  }

  if (owner(底版) !== owner(新版)) lines.push(`负责机器人：${owner(底版) || '（空）'} → ${owner(新版) || '（空）'}`);

  // 按原号配对
  const old = new Map(底版.节点.map((n, i) => [String(n.号), { n, i }]));
  const used = new Set();
  const pairs = 新版.节点.map((n) => {
    if (n.原号 == null || n.原号 === '') return null;
    const key = String(n.原号);
    if (!old.has(key) || used.has(key)) throw new Error(`原号对不上或重复：${key}`);
    used.add(key);
    return old.get(key);
  });

  // 前后顺序没变的最长一串（按底版位置的最长递增子序列）不算移动
  const chains = [];
  pairs.forEach((p, i) => {
    if (!p) return;
    let best = [];
    for (let j = 0; j < i; j += 1) {
      if (chains[j] && pairs[j].i < p.i && chains[j].length > best.length) best = chains[j];
    }
    chains[i] = [...best, i];
  });
  const stay = new Set(chains.reduce((a, c) => (c && c.length > a.length ? c : a), []));

  底版.节点.forEach((n, i) => {
    if (!used.has(String(n.号))) lines.push(`删除第 ${号(n, i)} 步 ${clean(n.名)}`);
  });
  新版.节点.forEach((n, i) => {
    const p = pairs[i];
    if (!p) {
      lines.push(`新增${describe(n, i)}`);
      return;
    }
    const at = `第 ${号(n, i)} 步 ${clean(n.名)}`;
    if (!stay.has(i)) lines.push(`${clean(p.n.名)}：移到第 ${号(n, i)} 步`);
    for (const [label, get] of 字段) {
      const a = get(p.n, 底版);
      const b = get(n, 新版);
      if (a !== b) lines.push(`${at}：${label} ${a} → ${b}`);
    }
    const a = clean(p.n.工作内容);
    const b = clean(n.工作内容);
    if (a !== b) {
      const quote = (s) => s.split('\n').map((x) => `    ${x}`).join('\n');
      lines.push(`${at}：工作内容已改\n  改前：\n${quote(a)}\n  改后：\n${quote(b)}`);
    }
  });

  // 复制出来的是一个新流程，内容没改也要有这一条
  if (复制自) return [`${head}｜复制自“${复制自.类型}”第 ${复制自.版本} 版`, ...lines].join('\n');
  return lines.length ? [head, ...lines].join('\n') : '';
}

if (typeof window !== 'undefined') window.flowDiff = flowDiff;
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  process.stdout.write(flowDiff(JSON.parse(require('fs').readFileSync(0, 'utf8'))));
}
