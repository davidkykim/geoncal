import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// 건캘 위젯·캘린더 구독용. ?key=위젯키 가 맞아야 응답한다.
// format=json(기본): 앞으로 days일(기본 14) 일정 / format=ics: 캘린더 구독
// 반복 일정(repeat)은 JSON에서는 회차별로 펼치고, ICS에서는 RRULE·EXDATE로 보낸다.
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CAT: Record<string, [string, string]> = {
  school: ["학교", "#6A4FA3"], job: ["취업", "#B83A2E"], samsung: ["삼성", "#1428A0"], meet: ["약속", "#8A5A3C"], kin: ["가족", "#2F7891"], life: ["개인", "#5D6B78"], etc: ["기타", "#6F6630"],
  mission: ["선교", "#1C7769"], worship: ["예배", "#3D4FB0"], serve: ["섬김", "#B87814"], edu: ["교육", "#4A8427"], family: ["경조사", "#A8435F"], fellow: ["교제", "#A23C8F"],
};
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const dow = (s: string) => new Date(s + "T00:00:00Z").getUTCDay();
const icsEsc = (s: string) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

// 앱(index.html)의 expand와 같은 규칙: 격주는 시작일이 든 주(일요일 시작) 기준, count는 뺀 날도 한 번으로 친다
const isRep = (e: any) => !!(e.repeat && e.repeat.freq === "weekly");
const repDays = (e: any) => (Array.isArray(e.repeat?.days) && e.repeat.days.length ? [...new Set(e.repeat.days.map(Number))] as number[] : [dow(e.start)]).sort((a, b) => a - b);
const stepOf = (e: any) => 7 * Math.max(1, Number(e.repeat.interval) || 1);
function expand(e: any, from: string, to: string): any[] {
  const end0 = e.end || e.start;
  if (!isRep(e)) return end0 >= from && e.start <= to ? [e] : [];
  const r = e.repeat, dur = diff(e.start, end0), step = stepOf(e), days = repDays(e), skip = new Set(r.skip || []);
  const lo = addDays(from, -dur), hi = r.until && r.until < to ? r.until : to;
  let w = addDays(e.start, -dow(e.start));
  if (!r.count && lo > w) w = addDays(w, Math.floor(diff(w, lo) / step) * step);
  const out: any[] = []; let n = 0;
  for (; w <= hi; w = addDays(w, step)) {
    for (const d of days) {
      const s = addDays(w, d);
      if (s < e.start) continue;
      if (s > hi) return out;
      if (r.count && ++n > r.count) return out;
      if (s >= lo && !skip.has(s)) out.push({ ...e, start: s, end: addDays(s, dur), od: s });
    }
  }
  return out;
}
// 뺀 날을 무시한 첫 회차 (ICS의 DTSTART는 실제 첫 회차여야 한다)
function firstOcc(e: any) {
  const days = repDays(e), step = stepOf(e);
  for (let w = addDays(e.start, -dow(e.start)); ; w = addDays(w, step))
    for (const d of days) { const s = addDays(w, d); if (s >= e.start) return s; }
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const key = u.searchParams.get("key") || "";
  const { data: own } = await sb.from("app_owner").select("widget_key").limit(1).single();
  if (!key || !own || key !== own.widget_key) return new Response("forbidden", { status: 403 });

  const { data: rows, error } = await sb.from("docs").select("id,data").eq("data->>kind", "event");
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  const all = (rows || []).map((r: any) => ({ id: r.id, ...r.data })).filter((e: any) => !e.deleted && e.start);

  if (u.searchParams.get("format") === "ics") {
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//geonkal//KO", "X-WR-CALNAME:건캘", "X-WR-TIMEZONE:Asia/Seoul", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
    const from = addDays(kstToday(), -60);
    const d = (s: string) => s.replace(/-/g, "");
    const t = (s: string) => (s || "00:00").replace(":", "") + "00";
    for (const e0 of all) {
      const rep = isRep(e0);
      if (rep ? (e0.repeat.until && e0.repeat.until < from) : (e0.end || e0.start) < from) continue;
      if (e0.src === "vision" && e0.cat === "job" && /-s[02]$/.test(e0.id)) continue;
      let e = e0;
      if (rep) { const s = firstOcc(e0); e = { ...e0, start: s, end: addDays(s, diff(e0.start, e0.end || e0.start)) }; }
      const allDay = e.allDay || !e.startTime;
      lines.push("BEGIN:VEVENT", `UID:${e.id}@geonkal`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`);
      if (allDay) {
        lines.push(`DTSTART;VALUE=DATE:${d(e.start)}`, `DTEND;VALUE=DATE:${d(addDays(e.end || e.start, 1))}`);
      } else {
        lines.push(`DTSTART;TZID=Asia/Seoul:${d(e.start)}T${t(e.startTime)}`);
        const et = e.endTime || e.startTime;
        lines.push(`DTEND;TZID=Asia/Seoul:${d(e.end || e.start)}T${t(et)}`);
      }
      if (rep) {
        const r = e.repeat;
        let rule = `RRULE:FREQ=WEEKLY;INTERVAL=${stepOf(e) / 7};WKST=SU;BYDAY=${repDays(e).map((x) => BYDAY[x]).join(",")}`;
        if (r.until) rule += allDay ? `;UNTIL=${d(r.until)}` : `;UNTIL=${d(r.until)}T145959Z`; // 종료일 23:59:59 KST
        else if (r.count) rule += `;COUNT=${r.count}`;
        lines.push(rule);
        for (const s of r.skip || []) lines.push(allDay ? `EXDATE;VALUE=DATE:${d(s)}` : `EXDATE;TZID=Asia/Seoul:${d(s)}T${t(e.startTime)}`);
      }
      lines.push(`SUMMARY:${icsEsc(e.title)}`, `CATEGORIES:${icsEsc((CAT[e.cat] || CAT.life)[0])}`);
      if (e.place) lines.push(`LOCATION:${icsEsc(e.place)}`);
      if (e.memo) lines.push(`DESCRIPTION:${icsEsc(e.memo)}`);
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return new Response(lines.join("\r\n"), { headers: { "Content-Type": "text/calendar; charset=utf-8" } });
  }

  const today = kstToday();
  const days = Math.min(60, Math.max(1, Number(u.searchParams.get("days")) || 14));
  const horizon = addDays(today, days - 1);
  const events = all
    .flatMap((e: any) => expand(e, today, horizon))
    .filter((e: any) => !(e.src === "vision" && e.cat === "job" && /-s[02]$/.test(e.id)))
    .map((e: any) => {
      const s = e.start < today ? today : e.start;
      const [cn, color] = CAT[e.cat] || CAT.life;
      return { id: e.od ? `${e.id}@${e.od}` : e.id, title: e.title, cat: e.cat, catName: cn, color, start: e.start, end: e.end || e.start, day: s, inDays: diff(today, s),
        allDay: !!e.allDay || !e.startTime, startTime: e.allDay ? "" : (e.startTime || ""), endTime: e.allDay ? "" : (e.endTime || ""), place: e.place || "",
        repeat: !!e.od, deadline: e.src === "vision" && /마감/.test(e.title || "") ? diff(today, e.start) : null };
    })
    .sort((a: any, b: any) => (a.day + (a.allDay ? "00:00" : a.startTime)).localeCompare(b.day + (b.allDay ? "00:00" : b.startTime)));
  return new Response(JSON.stringify({ today, events }), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
});
