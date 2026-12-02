import { buildTaskLine } from "../src/core/buildTaskLine";
import {
	captureBaseDate,
	captureDate,
	captureId,
	captureFileName,
	parseCapture,
	resolveCapture,
	serializeCapture,
} from "../src/capture/parse";
import { DEFAULT_TASK_DEFAULTS, RuleDef } from "../src/settings/Settings";

let pass = 0;
let fail = 0;
function eq(actual: unknown, expected: unknown, msg: string): void {
	if (JSON.stringify(actual) === JSON.stringify(expected)) {
		pass++;
	} else {
		fail++;
		console.error(
			`FAIL ${msg}\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`
		);
	}
}

// ── 줄 조립: 폼이 내던 줄과 같아야 한다 ──────────────────────────
eq(
	buildTaskLine({
		tag: "#task",
		gcal: "#gcal/work",
		text: " 회의 ",
		time: "09:00-10:00",
		priority: "⏫",
		id: "ab12cd",
		created: "2026-12-02",
		start: "2026-12-01",
		due: "2026-12-03",
	}),
	"- [ ] #task #gcal/work 회의 ⏰ 09:00-10:00 ⏫ 🆔 ab12cd ➕ 2026-12-02 🛫 2026-12-01 📅 2026-12-03",
	"모든 칸 — 태그 → gcal → 내용 → ⏰ → 우선순위 → 🆔 → ➕ → 🛫 → 📅"
);
eq(
	buildTaskLine({ tag: "#task", gcal: "", text: "", time: "", priority: "", id: "", created: "", start: "", due: "" }),
	"- [ ] #task 내용",
	"빈 칸은 빠지고 내용이 비면 「내용」"
);

// ── frontmatter 읽기 ──────────────────────────────────────────────
eq(
	parseCapture("---\nrule: SMTask\ntext: 회신: 확인\ntag: #task/Confirm\ndue:\n---\n"),
	{ rule: "SMTask", text: "회신: 확인", tag: "#task/Confirm", due: "" },
	"# 는 주석이 아니다 · 값은 첫 : 뒤 전부 · 빈 값"
);
eq(parseCapture("﻿---\r\nRule: 'A'\r\ntext: \"b\"\r\n---"), { rule: "A", text: "b" }, "BOM · CRLF · 키 소문자 · 따옴표");
eq(parseCapture("---\nrule: A\n"), null, "닫는 --- 없음 = 덜 쓰인 파일");
eq(parseCapture("rule: A\n"), null, "frontmatter 아님");

// ── 날짜 ─────────────────────────────────────────────────────────
const BASE = "2026-12-31";
eq(captureDate("", "today", BASE), BASE, "비면 규칙 기본 토큰");
eq(captureDate("tomorrow", "today", BASE), "2027-01-01", "tomorrow 는 캡처한 날 기준(해 넘김)");
eq(captureDate("+7", "", BASE), "2027-01-07", "+N");
eq(captureDate("none", "today", BASE), "", "none = 날짜 없음");
eq(captureDate("2026-12-05", "today", BASE), "2026-12-05", "ISO 그대로");
eq(captureDate("12/5", "today", BASE), null, "모르는 형식 = null");
eq(captureDate(undefined, "", BASE), "", "칸도 기본도 없음");

eq(captureBaseDate({}, "캡처-20261201-153000"), "2026-12-01", "파일 이름의 yyyyMMdd");
eq(captureBaseDate({ date: "2026-11-30" }, "캡처-20261201-153000"), "2026-11-30", "date 칸이 먼저");
eq(captureBaseDate({}, "아무거나"), null, "못 찾으면 null");

// ── 🆔: 같은 캡처 = 같은 🆔 ───────────────────────────────────────
const id1 = captureId("캡처-20261201-153000");
eq(/^[A-Za-z0-9]{6}$/.test(id1), true, "6자리 영숫자");
eq(captureId("캡처-20261201-153000"), id1, "같은 이름 = 같은 🆔");
eq(captureId("캡처-20261201-153001") === id1, false, "1초 차이 = 다른 🆔");

// ── 규칙으로 풀기 ─────────────────────────────────────────────────
const rule = (o: Partial<RuleDef> = {}): RuleDef => ({
	name: "SMTask",
	label: "🎵 매장음악",
	enabled: true,
	ribbon: true,
	file: "0. Note/SM.md",
	headings: [
		{ heading: "할 일", level: 2 },
		{ heading: "이슈", level: 2 },
	],
	heading: "할 일",
	level: 2,
	tags: ["#task/Develop", "#task/Issue"],
	gcals: [],
	defaults: { ...DEFAULT_TASK_DEFAULTS, due: "today", created: true, priority: "" },
	...o,
});
const RULES = [rule()];

const r1 = resolveCapture({ rule: "SMTask", text: "버그 수정" }, RULES, "2026-12-01");
eq(
	typeof r1 === "string" ? r1 : { target: r1.target, parts: r1.parts },
	{
		target: { heading: "할 일", level: 2 },
		parts: {
			tag: "#task/Develop",
			gcal: "",
			text: "버그 수정",
			time: "",
			priority: "",
			created: "2026-12-01",
			start: "",
			due: "2026-12-01",
		},
	},
	"빈 칸은 규칙 기본값 — 첫 태그 · 첫 헤딩 · 기본 📅 · ➕ = 캡처한 날"
);

const r2 = resolveCapture(
	{ rule: "🎵 매장음악", text: "x", tag: "task/Issue", heading: "## 이슈", due: "none", time: "9:00-10:30", priority: "🔺", gcal: "work" },
	RULES,
	"2026-12-01"
);
eq(
	typeof r2 === "string" ? r2 : [r2.target, r2.parts.tag, r2.parts.due, r2.parts.time, r2.parts.priority, r2.parts.gcal],
	[{ heading: "이슈", level: 2 }, "#task/Issue", "", "9:00-10:30", "🔺", "#gcal/work"],
	"라벨로도 찾음 · # 없는 태그 보정 · ## 뗀 헤딩 · none · 시각 · gcal 이름만"
);
const r3 = resolveCapture({ rule: "SMTask", text: "x", heading: "새 헤딩" }, RULES, "2026-12-01");
eq(typeof r3 === "string" ? r3 : r3.target, { heading: "새 헤딩", level: 0 }, "규칙에 없는 헤딩은 아무 단계로");

eq(resolveCapture({ text: "x" }, RULES, BASE), "rule 칸이 비어 있습니다", "rule 없음");
eq(resolveCapture({ rule: "없음", text: "x" }, RULES, BASE), "버튼을 찾지 못했습니다: 없음", "모르는 버튼");
eq(resolveCapture({ rule: "SMTask" }, RULES, BASE), "text 칸이 비어 있습니다", "내용 없음");
eq(resolveCapture({ rule: "SMTask", text: "x" }, [rule({ enabled: false })], BASE), "꺼진 버튼입니다: SMTask", "꺼진 버튼");
eq(resolveCapture({ rule: "SMTask", text: "x", due: "내일" }, RULES, BASE), "due 형식이 틀렸습니다: 내일", "날짜 형식");
eq(resolveCapture({ rule: "SMTask", text: "x", time: "9시" }, RULES, BASE), "time 형식이 틀렸습니다: 9시", "시각 형식");

// ── 0.19.1 폼이 쓰는 캡처: 저장 → 읽기 왕복 ─────────────────────────
{
	const text = serializeCapture({
		rule: "SMTask",
		text: "여러\n줄",
		tag: "#task/Issue",
		heading: "이슈",
		level: "2",
		due: "none",
		start: "",
		priority: "",
		created: "no",
		position: "top",
		date: "2026-12-01",
	});
	eq(text.split("\n")[0], "---", "첫 줄 ---");
	eq(text.includes("start:"), false, "빈 값은 적지 않는다");
	const f = parseCapture(text)!;
	eq(f.text, "여러 줄", "줄바꿈은 한 줄로");
	const r = resolveCapture(f, RULES, "2026-12-01");
	eq(
		typeof r === "string" ? r : [r.target, r.atTop, r.parts.due, r.parts.created, r.parts.tag],
		[{ heading: "이슈", level: 2 }, true, "", "", "#task/Issue"],
		"헤딩+단계 · 맨 위 · none → 날짜 없음 · created no → ➕ 없음"
	);
	const r2 = resolveCapture({ rule: "SMTask", text: "x" }, RULES, "2026-12-01");
	eq(typeof r2 === "string" ? r2 : r2.atTop, false, "position 없으면 규칙 기본(end)");
	const r3 = resolveCapture({ rule: "SMTask", text: "x", heading: "이슈", level: "3" }, RULES, "2026-12-01");
	eq(typeof r3 === "string" ? r3 : r3.target, { heading: "이슈", level: 3 }, "단계가 다르면 규칙 밖 헤딩으로");
	eq(
		captureFileName(new Date(2026, 0, 5, 7, 8, 9, 45)),
		"캡처-20260105-070809-045",
		"파일 이름 밀리초까지"
	);
	eq(captureBaseDate({}, "캡처-20260105-070809-045"), "2026-01-05", "새 이름에서도 날짜");
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
