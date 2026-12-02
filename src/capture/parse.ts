import { HeadingRef, RuleDef } from "../settings/Settings";
import { TaskLineParts } from "../core/buildTaskLine";
import { addDays } from "../core/dates";

/**
 * 캡처 파일 — 아이폰 단축어가 Obsidian 을 열지 않고 볼트 폴더에 저장하는 새 파일.
 *
 * ```
 * ---
 * rule: SMTask
 * text: 계약서 회신 확인
 * tag: #task/Confirm
 * due: tomorrow
 * ---
 * ```
 *
 * YAML 파서를 쓰지 않는다 — `tag: #task/X` 의 `#` 를 YAML 은 주석으로 읽어 값이
 * 사라진다. 단축어가 따옴표를 챙기게 하는 것보다 여기서 `키: 값` 을 그대로 읽는
 * 편이 단축어를 짧게 둔다. 값은 첫 `:` 뒤 전부다(내용에 `:` 가 있어도 된다).
 */
export type CaptureFields = Record<string, string>;

export function parseCapture(text: string): CaptureFields | null {
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return null;
	const out: CaptureFields = {};
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim() === "---") return out;
		const at = line.indexOf(":");
		if (at < 0) continue;
		const key = line.slice(0, at).trim().toLowerCase();
		if (!key || key.startsWith("#")) continue;
		out[key] = unquote(line.slice(at + 1).trim());
	}
	return null; // 닫는 --- 가 없다 — 아직 덜 쓰였거나 깨진 파일
}

function unquote(v: string): string {
	if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) {
		return v.slice(1, -1);
	}
	return v;
}

/** 캡처 하나를 규칙에 맞춰 푼 결과. 🆔 는 부르는 쪽이 붙인다. */
export interface ResolvedCapture {
	rule: RuleDef;
	target: HeadingRef;
	/** 헤딩 바로 밑(true) / 목록 끝(false) */
	atTop: boolean;
	parts: Omit<TaskLineParts, "id">;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const NO = new Set(["no", "false", "off", "0", "none"]);
const TIME = /^\d{1,2}:\d{2}(-\d{1,2}:\d{2})?$/;

/**
 * 비운 칸은 규칙의 기본값으로 — 폼에서 그 버튼을 눌러 넣은 것과 같은 줄이 나온다.
 *
 * 날짜 기준은 **캡처한 날**(base)이다. 어제 캡처한 「오늘」은 어제다 — 처리하는
 * 기기가 언제 켜지든 결과가 같아야 한다. ➕ 생성일도 캡처한 날.
 *
 * 실패면 사람이 읽을 이유를 담은 문자열을 돌려준다(캡처 파일은 남긴다).
 */
export function resolveCapture(
	f: CaptureFields,
	rules: RuleDef[],
	base: string
): ResolvedCapture | string {
	const name = (f.rule ?? "").trim();
	if (!name) return "rule 칸이 비어 있습니다";
	const rule = rules.find((r) => r.name === name) ?? rules.find((r) => r.label === name);
	if (!rule) return `버튼을 찾지 못했습니다: ${name}`;
	if (!rule.enabled) return `꺼진 버튼입니다: ${name}`;

	const text = (f.text ?? "").trim();
	if (!text) return "text 칸이 비어 있습니다";

	const want = (f.heading ?? "").trim().replace(/^#+\s*/, "");
	const lv = Number((f.level ?? "").trim());
	const level = Number.isInteger(lv) && lv >= 0 && lv <= 6 && (f.level ?? "").trim() ? lv : null;
	const target = want
		? rule.headings.find((h) => h.heading === want && (level === null || h.level === level)) ??
			{ heading: want, level: level ?? 0 }
		: rule.headings[0];
	if (!target) return `넣을 헤딩이 없습니다: ${name}`;

	let tag = (f.tag ?? "").trim();
	if (tag && !tag.startsWith("#")) tag = `#${tag}`;
	if (!tag) tag = rule.tags[0] ?? "#task";

	let gcal = (f.gcal ?? "").trim();
	if (gcal && !gcal.startsWith("#")) gcal = `#gcal/${gcal}`;
	if (!gcal) gcal = rule.gcals[0] ?? "";

	const time = (f.time ?? "").trim();
	if (time && !TIME.test(time)) return `time 형식이 틀렸습니다: ${time}`;

	const d = rule.defaults;
	const due = captureDate(f.due, d.due, base);
	const start = captureDate(f.start, d.start, base);
	if (due === null) return `due 형식이 틀렸습니다: ${f.due}`;
	if (start === null) return `start 형식이 틀렸습니다: ${f.start}`;

	const pos = (f.position ?? "").trim().toLowerCase();
	const created = (f.created ?? "").trim().toLowerCase();
	return {
		rule,
		target,
		atTop: pos ? pos === "top" : d.position === "top",
		parts: {
			tag,
			gcal,
			text,
			time,
			priority: f.priority !== undefined && f.priority.trim() ? f.priority.trim() : d.priority,
			created: created ? (NO.has(created) ? "" : base) : d.created ? base : "",
			start,
			due,
		},
	};
}

/**
 * 날짜 칸 하나. 비었으면 규칙 기본 토큰, `none` 은 날짜 없음.
 * today · tomorrow · +N · YYYY-MM-DD. 모르는 값이면 null.
 */
export function captureDate(
	value: string | undefined,
	fallback: string,
	base: string
): string | null {
	const v = (value ?? "").trim().toLowerCase();
	const token = v || fallback;
	if (!token || token === "none" || token === "-") return "";
	if (token === "today") return base;
	if (token === "tomorrow") return addDays(base, 1);
	const plus = /^\+(\d{1,3})$/.exec(token);
	if (plus) return addDays(base, Number(plus[1]));
	if (ISO.test(token)) return token;
	return null;
}

/**
 * 캡처한 날. `date:` 칸 → 파일 이름의 yyyyMMdd → 없으면 null(부르는 쪽이 오늘로).
 */
export function captureBaseDate(f: CaptureFields, fileName: string): string | null {
	const d = (f.date ?? "").trim();
	if (ISO.test(d)) return d;
	const m = /(\d{4})(\d{2})(\d{2})[-_ ]?\d{0,6}/.exec(fileName);
	if (m) return `${m[1]}-${m[2]}-${m[3]}`;
	return null;
}

const ID_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * 캡처 파일 이름에서 정해지는 6자리 🆔. **같은 캡처 = 같은 🆔** 이라서, 두 기기가
 * 같은 캡처를 처리하거나 넣은 뒤 지우기 전에 끊겨도 「이미 있음」으로 알아본다.
 * FNV-1a 두 갈래(시드가 다른)를 이어 62진수 6자리로.
 */
export function captureId(fileName: string): string {
	const h = (seed: number): number => {
		let x = seed >>> 0;
		for (let i = 0; i < fileName.length; i++) {
			x ^= fileName.charCodeAt(i);
			x = Math.imul(x, 0x01000193) >>> 0;
		}
		return x;
	};
	let a = h(0x811c9dc5);
	let b = h(0x9e3779b9);
	let id = "";
	for (let i = 0; i < 6; i++) {
		const src = i < 3 ? a : b;
		id += ID_CHARS[src % 62];
		if (i < 3) a = Math.floor(a / 62);
		else b = Math.floor(b / 62);
	}
	return id;
}

/** 캡처 파일 본문. 빈 값은 적지 않는다(= 규칙 기본값) — 날짜를 비우려면 "none" 을 넣는다. */
export function serializeCapture(f: CaptureFields): string {
	const lines = ["---"];
	for (const [k, v] of Object.entries(f)) {
		const val = (v ?? "").replace(/\r?\n/g, " ").trim();
		if (val) lines.push(`${k}: ${val}`);
	}
	lines.push("---", "");
	return lines.join("\n");
}

/** 캡처 파일 이름(확장자 없음). 같은 초에 연달아 넣어도 겹치지 않게 밀리초까지. */
export function captureFileName(now: Date): string {
	const p = (n: number, w = 2) => String(n).padStart(w, "0");
	return (
		`캡처-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}` +
		`-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${p(now.getMilliseconds(), 3)}`
	);
}
