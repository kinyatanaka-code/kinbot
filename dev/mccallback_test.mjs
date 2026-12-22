import test from "node:test";
import assert from "node:assert/strict";
import { callbackBoard } from "../server/mccallback.js";
import { callbackShiftWindows } from "../server/mcdash.js";

const day = "2026-11-27", due = day+"T15:00:00+09:00", time = Date.parse(due);
const members = ["山田","田中"].map((name,i)=>({email:i+"@example.test",name:name+"太郎",p:{name,sf:name+"太郎"}}));
const promise = {id:1, caller:members[0].email, next_at:due};
const shifts = await callbackShiftWindows(async (_owner,_id,range)=>range.startsWith("shifts!") ?
  [[],["山田",day,"off"],["田中",day,"full"]] : [[],["full","09:00","18:00","12:00","13:00"]]);
test("本人が休みなら勤務者に渡し、休憩中の時刻でもその日の出勤者に渡す・欠勤は未割当に残す",()=>{
  assert.equal(callbackBoard([promise],shifts,members,time)[0].owner,members[1].email);
  assert.equal(callbackBoard([promise],shifts,members,time)[0].offHours,false);
  const lunch = {...promise,next_at: day+"T12:30:00+09:00"};
  const [l] = callbackBoard([lunch],shifts,members,Date.parse(lunch.next_at));
  assert.equal(l.owner,members[1].email); assert.equal(l.offHours,true);
  assert.equal(callbackBoard([promise],[...shifts,{...shifts[0],absent:true}],members,time)[0].owner,"");
});
test("指定日に出勤者がいれば、勤務時間の外の指定でもだれかに付く（その時刻に勤務中の人が先）",()=>{
  const sh = [{email:"shift:山田",name:"山田",day,start_min:9*60,end_min:12*60},{email:"shift:田中",name:"田中",day,start_min:13*60,end_min:18*60}];
  // 11時：勤務中の山田さん
  assert.equal(callbackBoard([{...promise,caller:"x@example.test",next_at:day+"T11:00:00+09:00"}],sh,members,Date.parse(day+"T08:00:00+09:00"))[0].owner,members[0].email);
  // 12:30：だれも勤務中でない → このあと勤務がある田中さん
  assert.equal(callbackBoard([{...promise,caller:"x@example.test",next_at:day+"T12:30:00+09:00"}],sh,members,Date.parse(day+"T08:00:00+09:00"))[0].owner,members[1].email);
  // 19時：勤務の後 → その日の出勤者のどちらか（未割当にしない）
  const [ev] = callbackBoard([{...promise,caller:"x@example.test",next_at:day+"T19:00:00+09:00"}],sh,members,Date.parse(day+"T08:00:00+09:00"));
  assert.ok(ev.owner); assert.equal(ev.offHours,true);
  // 出勤者のいない日は未割当
  assert.equal(callbackBoard([{...promise,next_at:"2026-11-28T15:00:00+09:00"}],sh,members,Date.parse(day+"T08:00:00+09:00"))[0].status,"未割当");
});
test("前の記録を結びつけて Zoom と1日合わない発信は閉じる",()=>{
  const p = callbackBoard([{...promise,attempt:9,actual_caller:members[0].email,attempt_at:new Date(time+3600e3)}],shifts,members,time+2*86400e3)[0];
  assert.equal(p.status,"発信済み（照合なし）"); assert.equal(p.onTime,false);
  assert.equal(callbackBoard([{...promise,attempt:9,actual_caller:members[0].email,attempt_at:new Date(time+3600e3)}],shifts,members,time+2*3600e3)[0].status,"発信照合待ち");
});
test("指定の前・期限境界・発信未照合は期限内に含めない",()=>{
  const late = time+900000;
  for (const [actual,onTime] of [[time-1,false],[time,true],[late-1,true],[late,false],[null,false]]) {
    const p = callbackBoard([{...promise, attempt:2, actual_at:actual && new Date(actual)}],shifts,members,late)[0];
    assert.equal(p.onTime,onTime);
    assert.equal(p.eligible,true);
  }
  const [unassigned] = callbackBoard([promise],[],members,late);
  assert.equal(unassigned.status,"未割当"); assert.equal(unassigned.eligible,true);
});
test("同時刻の複数の約束を勤務者間で分担",()=>{
  const all = [...shifts,...shifts.map(s=>({...s,email:"shift:山田",name:"山田"}))];
  const board = callbackBoard([promise,{...promise,id:2}],all,members,time);
  assert.equal(new Set(board.map(p=>p.owner)).size,2);
});
test("重さ：約束300件・30人・1か月分のシフトで割り振りを作る",async()=>{
  const { perf } = await import("./mcperf.mjs");
  const ppl = Array.from({length:30},(_,i)=>({email:i+"@example.test",name:"人"+i+"太郎",p:{name:"人"+i,sf:"人"+i+"太郎"}}));
  const sh = [];
  for (let d=1; d<=31; d++) for (const m of ppl) sh.push({email:"shift:"+m.p.name,name:m.p.name,day:`2026-12-${String(d).padStart(2,"0")}`,start_min:540+(d%3)*60,end_min:1080});
  const ps = Array.from({length:300},(_,i)=>({id:i,caller:ppl[i%30].email,next_at:`2026-12-${String(1+i%28).padStart(2,"0")}T0${i%9}:30:00+09:00`}));
  await perf("callbackBoard 300件×30人", () => callbackBoard(ps,sh,ppl,Date.parse("2026-12-01T00:00:00+09:00")), { ms: 50 });
});
