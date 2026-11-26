import { randomUUID } from "node:crypto";
import { gmailGetThread, gmailSend, parseEmailAddr } from "./google.js";

export async function ensureSequences(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_mail_sequence_templates (
    sender text NOT NULL, name text NOT NULL, steps jsonb NOT NULL, doc_id text NOT NULL,
    PRIMARY KEY(sender,name))`);
  await q(`CREATE TABLE IF NOT EXISTS mc_mail_sequence (
    id serial PRIMARY KEY, batch uuid NOT NULL, sender text NOT NULL, lead_id int NOT NULL,
    company text NOT NULL, recipient text NOT NULL, steps jsonb NOT NULL, doc_id text NOT NULL,
    room_url text, step int NOT NULL DEFAULT 0, threads text[] NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'draft', due_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), note text, UNIQUE(batch,recipient))`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS mc_mail_seq_active ON mc_mail_sequence(recipient)
    WHERE status IN ('queued','checking','sending','unknown')`);
  await q("CREATE INDEX IF NOT EXISTS mc_mail_seq_due ON mc_mail_sequence(due_at,id) WHERE status='queued'");
  await q("ALTER TABLE mc_mail_sequence ADD COLUMN IF NOT EXISTS optout_token uuid");
  await q("CREATE UNIQUE INDEX IF NOT EXISTS mc_mail_seq_optout ON mc_mail_sequence(optout_token)");
}

export function validateSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 10) throw new Error("ステップは1〜10通で指定してください");
  return steps.map((s, i) => {
    const subject = String(s.subject || "").trim(), body = String(s.body || "").trim(), days = Number(s.days);
    if (!subject || /[\r\n]|\{URL\}/.test(subject) || subject.length > 300 || !body || body.length > 8000) throw new Error(`${i+1}通目の件名・本文を確認してください。{URL}は本文に指定できます`);
    if (!Number.isInteger(days) || days < (i ? 1 : 0) || days > 365) throw new Error(`${i+1}通目の送信間隔を確認してください`);
    return { subject, body, days };
  });
}

export function registerSequences(app, { P, ensure, guard, me, recipientFor, identity, documentFor, createRoom, render, publicUrl, deliveryEnabled = process.env.MC_SEQUENCE_DELIVERY_ENABLED === "1", send = gmailSend, thread = gmailGetThread }) {
  const base = "/api/mccall/mail-sequences";
  app.get(base + "/templates",guard(async(req,res)=>{
    const r=await P().query("SELECT name,steps,doc_id FROM mc_mail_sequence_templates WHERE sender=$1 ORDER BY name",[me(req)]);
    res.json({items:r.rows});
  }));
  app.post(base + "/templates",guard(async(req,res)=>{
    const name=String(req.body.name || "").trim();
    if(!name || name.length>100) return res.status(400).json({error:"テンプレート名は1〜100文字で入力してください"});
    let steps;
    try { steps=validateSteps(req.body.steps); } catch(e) { return res.status(400).json({error:e.message}); }
    await P().query(`INSERT INTO mc_mail_sequence_templates(sender,name,steps,doc_id) VALUES($1,$2,$3,$4)
      ON CONFLICT(sender,name) DO UPDATE SET steps=excluded.steps,doc_id=excluded.doc_id`,[me(req),name,JSON.stringify(steps),String(req.body.docId || "")]);
    res.json({ok:true});
  }));
  app.post(base + "/preview", guard(async (req, res) => {
    const { ids, steps, docId } = req.body;
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(Number.isSafeInteger)) return res.status(400).json({error:"1〜100社を選んでください"});
    let templates;
    try { templates = validateSteps(steps); } catch (e) { return res.status(400).json({error:e.message}); }
    const who = await identity(req);
    const doc = docId ? await documentFor(docId) : null;
    if (doc && !templates.some(s => s.body.includes("{URL}"))) return res.status(400).json({error:"資料を送る本文に {URL} を入れてください"});
    if (!doc && templates.some(s => /\{(?:URL|資料名)\}/.test(s.body + s.subject))) return res.status(400).json({error:"差し込むDocRoom資料を選んでください"});
    const items = [], excluded = [], seen = new Set();
    const pending = [...new Set(ids)];
    // SFの照会が必要な宛先もあるため少数ずつ並列に読む。
    for (let i = 0; i < pending.length; i += 5) {
      const group = pending.slice(i,i+5);
      const checks = await Promise.allSettled(group.map(id => recipientFor(req,id)));
      for (const [j,result] of checks.entries()) {
        const id = group[j];
        if (result.status === "rejected") { excluded.push({id, reason:result.reason.message}); continue; }
        const {lead,to} = result.value;
        if (seen.has(to) || who.cc.includes(to) || to === me(req)) { excluded.push({id, reason:"宛先が重複しています"}); continue; }
        seen.add(to);
        if (!publicUrl) throw new Error("配信停止ページの公開URLが未設定です");
        const token = randomUUID();
        const unsubscribe = `${publicUrl}/u/seq-${token}`;
        const steps = templates.map(s => {
          const mail = render(s,lead,who,doc);
          return {...mail, body: mail.body + "\n\n今後のご案内の配信停止はこちら\n" + unsubscribe};
        });
        items.push({id, company:lead.company || "", to, steps, token});
      }
    }
    const batch = randomUUID();
    await P().query("DELETE FROM mc_mail_sequence WHERE sender=$1 AND status='draft' AND updated_at < now()-interval '1 day'",[me(req)]);
    if (items.length) await P().query(`INSERT INTO mc_mail_sequence(batch,sender,lead_id,company,recipient,steps,doc_id,optout_token)
      SELECT $1,$2,id,company,"to",steps,$3,token FROM jsonb_to_recordset($4::jsonb) AS x(id int,company text,"to" text,steps jsonb,token uuid)`,
      [batch,me(req),doc?.id || "",JSON.stringify(items)]);
    res.json({batch,items,excluded,cc:who.cc,deliveryEnabled});
  }));
  app.post(base + "/:batch/start", guard(async (req,res) => {
    if (!deliveryEnabled) return res.status(409).json({error:"自動配信は停止中です。予約は開始されていません"});
    await identity(req);
    const args = [req.params.batch,me(req)];
    try {
      const r = await P().query(`UPDATE mc_mail_sequence SET status='queued',updated_at=now(),
        due_at=now()+make_interval(days=>(steps->0->>'days')::int)
        WHERE batch=$1 AND sender=$2 AND status='draft' RETURNING id`,args);
      if (!r.rowCount && !(await P().query("SELECT 1 FROM mc_mail_sequence WHERE batch=$1 AND sender=$2",args)).rowCount)
        return res.status(404).json({error:"予約対象がありません"});
      res.json({ok:true});
    } catch(e) { if(e.code !== "23505") throw e; res.status(409).json({error:"配信中または送信結果未確認の宛先があります。対象から外して再度確認してください"}); }
  }));
  app.get(base, guard(async(req,res) => {
    const page = Math.max(0,parseInt(req.query.page,10)||0);
    const r = await P().query(`SELECT id,company,recipient,step,jsonb_array_length(steps) AS total,status,due_at,note
      FROM mc_mail_sequence WHERE sender=$1 AND status<>'draft' ORDER BY id DESC LIMIT 101 OFFSET $2`,[me(req),page*100]);
    res.json({items:r.rows.slice(0,100),more:r.rows.length>100});
  }));
  app.post(base + "/jobs/:id/stop", guard(async(req,res) => {
    const r = await P().query("UPDATE mc_mail_sequence SET status='stopped',note='手動停止' WHERE id=$1 AND sender=$2 AND status IN ('queued','checking','unknown')",[req.params.id,me(req)]);
    if (!r.rowCount) return res.status(409).json({error:"状態が変わりました。配信状況を更新してください"});
    res.json({ok:true});
  }));

  let busy = false;
  async function tick() {
    if (!deliveryEnabled || busy || !P()) return;
    busy = true;
    try {
      await ensure();
      await P().query("DELETE FROM mc_mail_sequence WHERE status='draft' AND updated_at < now()-interval '1 day'");
      await P().query(`UPDATE mc_mail_sequence SET status='unknown',note='処理が中断されました。Gmailの送信済みを確認してください'
        WHERE status IN ('checking','sending') AND updated_at < now()-interval '15 minutes'`);
      for (let i=0; i<20; i++) {
        const {rows:[job]} = await P().query(`UPDATE mc_mail_sequence SET status='checking',updated_at=now()
          WHERE id=(SELECT id FROM mc_mail_sequence WHERE status='queued' AND due_at<=now() ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
        if (!job) break;
        let sending = false;
        try {
          const req = {user:job.sender};
          const {lead,to} = await recipientFor(req,job.lead_id);
          const who = await identity(req);
          if (to !== job.recipient || who.cc.includes(to) || to === job.sender) throw new Error("宛先が変更または重複しています");
          for (const id of job.threads) {
            const history = await thread(job.sender,id);
            if (history.messages.some(m=>parseEmailAddr(m.from).toLowerCase()===to)) throw new Error("返信あり");
          }
          const step = job.steps[job.step];
          const url = step.body.includes("{URL}") ? await createRoom(lead,who,await documentFor(job.doc_id)) : job.room_url;
          const claim = await P().query("UPDATE mc_mail_sequence SET status='sending',room_url=$2,updated_at=now() WHERE id=$1 AND status='checking'",[job.id,url]);
          if (!claim.rowCount) continue;
          sending = true;
          const mail = await send(job.sender,{to,cc:who.cc.join(", "),subject:step.subject,bodyText:step.body.replaceAll("{URL}",()=>url)});
          if (!mail.threadId) throw new Error("Gmailのスレッドを確認できません");
          const next = job.steps[job.step+1];
          await P().query(`UPDATE mc_mail_sequence SET step=step+1,threads=array_append(threads,$2::text),status=$3,
            due_at=now()+make_interval(days=>$4),updated_at=now() WHERE id=$1 AND status='sending'`,[job.id,mail.threadId,next?"queued":"done",next?.days||0]);
        } catch (e) {
          await P().query("UPDATE mc_mail_sequence SET status=$2,note=$3,updated_at=now() WHERE id=$1 AND status IN ('checking','sending')",
            [job.id,sending?"unknown":"stopped",String(e.message).slice(0,300)]);
        }
      }
    } finally { busy=false; }
  }
  const timer=deliveryEnabled ? setInterval(()=>tick().catch(e=>console.error("[mail-sequence]",e.message)),15000) : null;
  timer?.unref();
  return {tick,timer};
}
