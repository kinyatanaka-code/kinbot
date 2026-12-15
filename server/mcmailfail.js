// MOCHICALL のメールが送れなかったとき、送った人のチームの FS（社員）にメールで知らせる
//   （2026-12-15 福井さん「メール送信エラーの時に担当のFSの管理者に向けてメールが送られるように」）。
//
// なぜ：インターン生は送れなかったことに気づかない・気づいても直し方が分からないことがあるので、見ている社員がすぐ手を打てるように。
//
// 決まり：
//   - 届け先は資料送付のチーム CC と同じ（docTeamCc：メンバー管理で同じチーム・在籍中の MOCHICA クローザー・本人は除く）。
//     チームが分からない人（管理者など）は届け先が無いので、ログに残すだけ。
//   - 知らせは送った人の Gmail から送る。その Gmail が使えないこと（連携切れ・許可なし）が多いので、
//     だめなら FS 本人の Gmail から本人あてに送る。
//   - 自分あて（試し送り）は知らせない。
//   - 同じ人・同じ宛先・同じ件名は30分に1回だけ（自動配信がまとめて落ちたときに、知らせが山にならないように）。
//   - Gmail の API は無料・AI は使わない。
//
// DB・Gmail は引数でもらう（dev/mcmailfail_check.mjs で偽物を渡して確かめられるように）。

const WAIT_MS = 30 * 60e3;

export function makeMailFail({ listMembers, listUsers, teamFs, send, isConnected, now = () => Date.now(), log = console }) {
  const seen = new Map();
  return async function notifyMailFail(owner, { to, subject, err, kind } = {}) {
    const from = String(owner || "").toLowerCase().trim();
    const dest = String(to || "").trim();
    if (!from || !dest || dest.toLowerCase() === from) return { ok: false, why: "self" };
    const key = `${from}|${dest.toLowerCase()}|${String(subject || "").slice(0, 120)}`;
    const t = now();
    for (const [k, at] of seen) if (t - at > WAIT_MS) seen.delete(k);
    if (seen.has(key)) return { ok: false, why: "dup" };
    seen.set(key, t);
    const [members, users] = await Promise.all([listMembers().catch(() => []), listUsers().catch(() => [])]);
    const name = (users.find((u) => String(u.email || "").toLowerCase() === from) || {}).name || from;
    let fsList = [];
    try { fsList = teamFs({ email: from, name }, members); } catch { fsList = []; }
    if (!fsList.length) {
      log.warn(`[mccall] メールを送れなかった知らせ：${name}（${from}）のチームの FS が分からないので送りません（宛先 ${dest}）`);
      return { ok: false, why: "noteam" };
    }
    const mailSubject = `【MOCHICALL】${name}さんのメールが送れませんでした`;
    const facts = [kind && `種類：${kind}`, `宛先：${dest}`, subject && `件名：${String(subject).slice(0, 200)}`, `理由：${String(err || "不明").slice(0, 300)}`].filter(Boolean);
    const bodyText = [
      `${name}さん（${from}）が MOCHICALL から送ろうとしたメールが、送れませんでした。\nお客様には、このメールは届いていません。`,
      facts.join("\n"),
      `${name}さんに声をかけて、原因（Google 連携・会議室 URL など）を直してから送り直すか、Gmail から手で送ってください。`,
      `（MOCHICALL から自動で送っています。${name}さんと同じチームの FS としてお届けしています）`,
    ].join("\n\n");
    // 1) 送った人の Gmail から FS 全員あて
    try {
      await send(from, { to: fsList.join(", "), subject: mailSubject, bodyText });
      log.log(`[mccall] メールを送れなかった知らせを ${fsList.join("・")} に送りました（${from} の Gmail・宛先 ${dest}）`);
      return { ok: true, to: fsList, via: from };
    } catch { /* 送った人の Gmail が使えない。下で FS 本人の Gmail から送る */ }
    // 2) FS 本人の Gmail から本人あて（Google 連携している人だけ）
    const done = [];
    for (const fs of fsList) {
      if (!(await isConnected(fs).catch(() => false))) continue;
      try { await send(fs, { to: fs, subject: mailSubject, bodyText }); done.push(fs); } catch {}
    }
    if (done.length) log.log(`[mccall] メールを送れなかった知らせを ${done.join("・")} に送りました（本人の Gmail から・宛先 ${dest}）`);
    else log.warn(`[mccall] メールを送れなかった知らせを、だれにも送れませんでした（${from}・宛先 ${dest}）`);
    return { ok: done.length > 0, to: done, via: "self" };
  };
}
