import { App, Notice, Platform, TAbstractFile, TFile, normalizePath } from "obsidian";
import type QuickAddButtonPlugin from "../main";
import { appendTask } from "../core/appendTask";
import { buildTaskLine } from "../core/buildTaskLine";
import { todayISO } from "../core/dates";
import { isDynamicTarget } from "../core/paths";
import { collectTaskIds } from "../core/taskId";
import {
	CaptureFields,
	captureBaseDate,
	captureFileName,
	captureId,
	parseCapture,
	resolveCapture,
	serializeCapture,
} from "./parse";

/** tasks-gcal-sync 가 run 끝마다 내는 이벤트(0.13.1~). 인자 `{ settled, trigger }`. */
const RUN_DONE = "tasks-gcal-sync:run-done";
const GCAL_ID = "tasks-gcal-sync";

/** 이 기기에서 캡처를 처리하지 않게 할 때 localStorage 에 "off". 기기마다 따로다. */
const LS_KEY = "quick-add-button-capture";
/**
 * 이 기기에서는 버튼 폼이 노트 대신 **캡처 파일로 저장**하는가. "on" | "off" | 없음(= 기본).
 * 기본은 아이폰만 켬 — 아이폰은 Obsidian 을 열자마자 넣는 일이 많아 Sync 가 덜 끝난 채
 * 공유 노트에 쓰게 된다. 새 파일은 겹칠 대상이 없으니 기다릴 필요가 없다.
 */
const LS_SAVE = "quick-add-button-capture-save";

/** 볼트 변경이 이만큼 잠잠해야 Sync 가 다 받았다고 본다 */
const QUIET_MS = 30_000;
/** gcal-sync 가 없을 때, 로드 후 최소 대기 */
const MIN_AFTER_LOAD_MS = 60_000;
/** gcal-sync 가 있는데 정착 신호가 안 오면(미인증 등) 이만큼 뒤 조용함 기준으로 넘어간다 */
const GCAL_WAIT_MAX_MS = 180_000;
/** 준비된 뒤 새 캡처가 들어왔을 때 — 같이 오는 다른 노트가 자리 잡을 시간 */
const NEW_FILE_QUIET_MS = 10_000;
const POLL_MS = 5_000;

/**
 * 캡처 파일을 규칙대로 목적지에 넣고 지운다.
 *
 * **왜 기다리나**: 공유 노트에 쓰기 전에 이 기기가 최신을 받아 둬야 한다. Sync 가
 * 덜 끝난 채 쓰면 다른 기기의 편집과 병합되며 블록이 복제된다 — 아이폰에서
 * QuickAdd 로 바로 쓸 때 매번 기다려야 했던 이유가 이것이다. 그 기다림을 사람
 * 대신 여기서 한다.
 *   1. tasks-gcal-sync 가 켜져 있으면 그 run 이 **미룬 것 없이** 끝났다는 신호
 *      (VaultGuard 가 Sync 뒤처짐을 안 봤고 콜드 스타트도 지남)를 기다린다.
 *   2. 없으면(또는 신호가 끝내 안 오면) 로드 후 1분 + 볼트 변경이 30초간 없을 때.
 *
 * **겹침**: 🆔 를 캡처 파일 이름에서 정해서 만든다. 볼트에 그 🆔 가 이미 있으면
 * 넣지 않고 캡처 파일만 지운다 — 두 기기가 같은 캡처를 처리하거나, 넣은 뒤
 * 지우기 전에 앱이 꺼져도 줄은 하나다.
 */
export class CaptureProcessor {
	private ready = false;
	private busy = false;
	private lastChange = Date.now();
	private pollTimer: number | null = null;
	private newFileTimer: number | null = null;
	/** 같은 실패를 매번 알리지 않으려고 — 경로 → 마지막으로 알린 이유 */
	private reported = new Map<string, string>();

	constructor(private app: App, private plugin: QuickAddButtonPlugin) {}

	/** onLayoutReady 뒤에 한 번 부른다. */
	start(): void {
		const p = this.plugin;
		p.registerEvent(
			// 다른 플러그인의 이벤트라 타입에 없다
			(this.app.workspace as unknown as {
				on(name: string, cb: (a?: { settled?: boolean }) => void): ReturnType<App["workspace"]["on"]>;
			}).on(RUN_DONE, (a) => {
				if (!a?.settled) return;
				if (!this.ready) this.markReady();
				else if (this.hasCaptures()) this.scheduleNewFile();
			})
		);
		const touch = (f: TAbstractFile): void => {
			this.lastChange = Date.now();
			if (this.ready && this.inFolder(f)) this.scheduleNewFile();
		};
		p.registerEvent(this.app.vault.on("create", touch));
		p.registerEvent(this.app.vault.on("modify", () => (this.lastChange = Date.now())));
		p.registerEvent(this.app.vault.on("delete", () => (this.lastChange = Date.now())));
		p.registerEvent(this.app.vault.on("rename", () => (this.lastChange = Date.now())));

		const gcalOn = !!(this.app as unknown as {
			plugins?: { enabledPlugins?: Set<string> };
		}).plugins?.enabledPlugins?.has(GCAL_ID);
		const startedAt = Date.now();
		const minWait = gcalOn ? GCAL_WAIT_MAX_MS : MIN_AFTER_LOAD_MS;

		this.pollTimer = window.setInterval(() => {
			if (this.ready) return this.stopPoll();
			const now = Date.now();
			if (now - startedAt >= minWait && now - this.lastChange >= QUIET_MS) this.markReady();
		}, POLL_MS);
		p.register(() => {
			this.stopPoll();
			if (this.newFileTimer !== null) window.clearTimeout(this.newFileTimer);
		});
	}

	/** 이 기기에서 처리하는가. 기본 켬. 캡처로 저장하는 기기는 처리하지 않는다. */
	enabledHere(): boolean {
		return !this.saveModeHere() && this.app.loadLocalStorage?.(LS_KEY) !== "off";
	}

	/** 이 기기에서 버튼 폼이 캡처 파일로 저장하는가. */
	saveModeHere(): boolean {
		if (!this.folder()) return false;
		const v = this.app.loadLocalStorage?.(LS_SAVE);
		if (v === "on") return true;
		if (v === "off") return false;
		return Platform.isIosApp && Platform.isPhone;
	}

	setSaveModeHere(on: boolean): void {
		this.app.saveLocalStorage?.(LS_SAVE, on ? "on" : "off");
	}

	/** 캡처 파일 하나를 만든다. 성공하면 파일 이름. */
	async save(fields: CaptureFields): Promise<string | null> {
		const folder = normalizePath(this.folder());
		try {
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
			let name = captureFileName(new Date());
			while (this.app.vault.getAbstractFileByPath(`${folder}/${name}.md`)) name += "x";
			await this.app.vault.create(`${folder}/${name}.md`, serializeCapture(fields));
			return name;
		} catch (e) {
			console.error("[quick-add-button] 캡처 저장 실패", e);
			new Notice(`⚠️ 캡처 저장 실패: ${e instanceof Error ? e.message : e}`);
			return null;
		}
	}

	setEnabledHere(on: boolean): void {
		this.app.saveLocalStorage?.(LS_KEY, on ? null : "off");
	}

	/** 명령·설정 버튼. 정착을 기다리지 않는다 — 사람이 지금 하라고 한 것이다. */
	async runNow(): Promise<void> {
		const n = await this.process(true);
		if (n === 0) new Notice("처리할 캡처가 없습니다");
	}

	private markReady(): void {
		this.ready = true;
		this.stopPoll();
		if (this.enabledHere()) void this.process(false);
	}

	private stopPoll(): void {
		if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
		this.pollTimer = null;
	}

	/** 새 캡처가 들어왔다 — 볼트가 잠깐 잠잠해지면 처리. */
	private scheduleNewFile(): void {
		if (this.newFileTimer !== null) window.clearTimeout(this.newFileTimer);
		this.newFileTimer = window.setTimeout(() => {
			this.newFileTimer = null;
			if (Date.now() - this.lastChange < NEW_FILE_QUIET_MS) return this.scheduleNewFile();
			if (this.enabledHere()) void this.process(false);
		}, NEW_FILE_QUIET_MS);
	}

	private folder(): string {
		return this.plugin.settings.captureFolder;
	}

	private inFolder(f: TAbstractFile): boolean {
		const folder = this.folder();
		return !!folder && f instanceof TFile && f.parent?.path === folder;
	}

	private captures(): TFile[] {
		const folder = this.folder();
		if (!folder) return [];
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.parent?.path === folder && !f.basename.startsWith("_"))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	private hasCaptures(): boolean {
		return this.captures().length > 0;
	}

	/** 처리한(넣었거나 이미 있던) 캡처 수. */
	private async process(manual: boolean): Promise<number> {
		if (this.busy) return 0;
		const files = this.captures();
		if (!files.length) return 0;
		this.busy = true;
		let done = 0;
		try {
			const used = await collectTaskIds(this.app);
			for (const f of files) {
				const text = await this.app.vault.read(f);
				const fields = parseCapture(text);
				// 닫는 --- 가 없다 = 동기화가 아직 덜 가져왔을 수 있다. 조용히 다음으로.
				if (!fields) {
					if (manual) this.report(f, "frontmatter(--- … ---)를 읽지 못했습니다");
					continue;
				}
				const base = captureBaseDate(fields, f.basename) ?? todayISO();
				const r = resolveCapture(fields, this.plugin.settings.rules, base);
				if (typeof r === "string") {
					this.report(f, r);
					continue;
				}
				if (isDynamicTarget(r.rule.file)) {
					this.report(f, `「${r.rule.name}」은 열린 노트 기준 버튼이라 캡처에 쓸 수 없습니다`);
					continue;
				}

				const id = captureId(f.basename);
				if (!used.has(id)) {
					const line = buildTaskLine({ ...r.parts, id });
					const at = await appendTask(
						this.app,
						r.rule,
						line,
						r.atTop,
						"",
						r.target
					);
					if (!at) continue; // appendTask 가 이유를 이미 알렸다. 파일은 남긴다.
					used.add(id);
				}
				await this.app.vault.trash(f, false);
				this.reported.delete(f.path);
				done++;
			}
		} catch (e) {
			console.error("[quick-add-button] 캡처 처리 실패", e);
			new Notice(`⚠️ 캡처 처리 중 오류: ${e instanceof Error ? e.message : e}`);
		} finally {
			this.busy = false;
		}
		if (done > 1) new Notice(`📥 캡처 ${done}건을 넣었습니다`);
		return done;
	}

	private report(f: TFile, why: string): void {
		if (this.reported.get(f.path) === why) return;
		this.reported.set(f.path, why);
		new Notice(`⚠️ 캡처 ${f.basename}: ${why}`, 10000);
	}
}
