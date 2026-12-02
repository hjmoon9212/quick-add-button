import { App, Notice, PluginSettingTab, Setting, TFile } from "obsidian";
import type QuickAddButtonPlugin from "../main";
import { targetLabel } from "../core/appendTask";
import { hasHeading, headingsOf } from "../core/headings";
import { isDynamicTarget } from "../core/paths";
import { RuleDef, blankRule } from "./Settings";
import { RuleEditModal } from "./RuleEditModal";
import { ConfirmModal } from "../ui/ConfirmModal";
import { normalizeSettings } from "./validate";

/**
 * 규칙(= 버튼)을 설정창에서 직접 추가·편집·정렬한다.
 *
 * data.json 을 손으로 고치는 건 예외 경로여야 한다 — 파일을 손으로 고치게
 * 만드는 순간, 정의가 흩어지고 동기화를 사람이 떠맡는 문제가 되돌아온다.
 */
export class QuickAddButtonSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: QuickAddButtonPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("qab-settings");

		this.renderUsage(containerEl);

		new Setting(containerEl).setName("규칙").setHeading();

		const list = containerEl.createEl("div", { cls: "qab-rules" });
		this.plugin.settings.rules.forEach((rule, i) => this.renderRule(list, rule, i));

		if (!this.plugin.settings.rules.length) {
			list.createEl("div", {
				cls: "qab-hint",
				text: "규칙이 없습니다. 아래에서 추가하세요.",
			});
		}

		new Setting(containerEl).addButton((b) =>
			b
				.setButtonText("＋ 규칙 추가")
				.setCta()
				.onClick(() =>
					new RuleEditModal(
						this.app,
						blankRule(),
						this.plugin.settings.rules,
						-1,
						async (next) => {
							this.plugin.settings.rules.push(next);
							await this.plugin.saveSettings();
							this.display();
						}
					).open()
				)
		);

		this.renderRulesFile(containerEl);
		this.renderCapture(containerEl);
		this.renderPortability(containerEl);
	}

	/**
	 * 아이폰 캡처. 단축어가 Obsidian 을 열지 않고 이 폴더에 새 파일을 저장하면,
	 * 어느 기기든 Obsidian 이 켜지고 동기화가 정착한 뒤 규칙대로 넣고 지운다.
	 */
	private renderCapture(root: HTMLElement): void {
		new Setting(root).setName("캡처").setHeading();

		new Setting(root)
			.setName("캡처 폴더")
			.setDesc(
				"이 폴더의 .md 파일(이름이 _ 로 시작하는 것 제외)을 frontmatter 의 rule · text 등으로 " +
					"그 버튼처럼 넣고 휴지통으로 보냅니다. 비우면 캡처를 처리하지 않습니다."
			)
			.addText((t) => {
				t.setPlaceholder("예: 0. Note/0. Inbox/캡처").setValue(this.plugin.settings.captureFolder);
				t.inputEl.onblur = async () => {
					const next = t.getValue().trim().replace(/^\/+|\/+$/g, "");
					if (next === this.plugin.settings.captureFolder) return;
					this.plugin.settings.captureFolder = next;
					await this.plugin.saveSettings();
				};
			});

		new Setting(root)
			.setName("이 기기에서는 캡처로 저장")
			.setDesc(
				"기기마다 따로 정합니다(기본: 아이폰만 켬). 켜면 버튼 폼이 노트에 바로 쓰지 않고 " +
					"캡처 폴더에 새 파일로 저장합니다 — 동기화를 기다리지 않아도 겹치지 않습니다. " +
					"넣는 일은 다른 기기가 합니다. 열린 노트 기준(@current·상대경로) 버튼은 그대로 바로 넣습니다."
			)
			.addToggle((t) =>
				t.setValue(this.plugin.capture.saveModeHere()).onChange((on) => {
					this.plugin.capture.setSaveModeHere(on);
					this.display();
				})
			);

		new Setting(root)
			.setName("이 기기에서 처리")
			.setDesc(
				"기기마다 따로 정합니다. 끄면 이 기기는 캡처 파일을 건드리지 않습니다. " +
					"캡처로 저장하는 기기는 처리하지 않습니다."
			)
			.addToggle((t) =>
				t
					.setValue(this.plugin.capture.enabledHere())
					.onChange((on) => this.plugin.capture.setEnabledHere(on))
			)
			.addButton((b) =>
				b.setButtonText("지금 처리").onClick(() => void this.plugin.capture.runNow())
			);
	}

	/**
	 * 규칙을 볼트 파일에 두는 칸.
	 *
	 * `.obsidian` 안은 Obsidian Sync 의 「설치된 커뮤니티 플러그인」 토글로만
	 * 오가는데, 그걸 켜면 `main.js` 까지 같이 다녀서 오래 잠들었던 기기가 옛
	 * 코드를 밀어 올린다(노트의 "Sync 배포가 롤백을 만든다"). 규칙만 볼트
	 * 파일로 내보내면 그 토글은 끈 채로 규칙이 기기끼리 공유된다.
	 */
	private renderRulesFile(root: HTMLElement): void {
		const current = this.plugin.settings.rulesFile;

		new Setting(root)
			.setName("규칙 파일")
			.setDesc(
				"규칙을 이 볼트 파일에 둡니다. 비워 두면 data.json 안에 둡니다(기기마다 따로). " +
					".md 로 적으면 노트의 json 블록에 들어가 동기화·버전 기록이 그대로 붙습니다."
			)
			.addText((t) => {
				t.setPlaceholder("예: 자료/quick-add-button 규칙.md").setValue(current);
				// 타이핑 중간마다 파일을 만들지 않도록 칸을 벗어날 때만 반영한다.
				t.inputEl.onblur = () => void this.plugin.setRulesFile(t.getValue());
				t.inputEl.addEventListener("keydown", (e) => {
					if (e.key === "Enter") t.inputEl.blur();
				});
			});

		if (!current) return;

		const file = this.app.vault.getAbstractFileByPath(current);
		root.createEl("div", {
			cls: file instanceof TFile ? "qab-hint" : "qab-hint-error",
			text:
				file instanceof TFile
					? `규칙 ${this.plugin.settings.rules.length}개를 ${current} 에서 읽고 씁니다.`
					: `⚠️ ${current} 가 아직 없습니다. 규칙을 저장하면 만들어집니다.`,
		});
	}

	/** 버튼을 어떻게 넣는지 — 붙여넣을 것 하나만 보여준다. */
	private renderUsage(root: HTMLElement): void {
		const fence = "`".repeat(3);
		const snippet = [fence + "quick-add-button", fence].join("\n");

		root.createEl("p", {
			cls: "qab-usage-lead",
			text: "노트에 아래 블록을 붙여넣으면 켜져 있는 버튼이 모두 나옵니다.",
		});

		const box = root.createEl("div", { cls: "qab-usage" });
		box.createEl("pre", { cls: "qab-code", text: snippet });
		const copy = box.createEl("button", { text: "복사" });
		copy.onclick = async () => {
			await navigator.clipboard.writeText(snippet);
			copy.setText("복사됨");
			window.setTimeout(() => copy.setText("복사"), 1200);
		};

		const more = root.createEl("div", { cls: "qab-usage-more" });
		more.createEl("div", { text: "일부만 넣으려면 블록 안에 한 줄 더:" });
		const dl = more.createEl("dl");
		dl.createEl("dt", { text: "rules: TempTask, ProjIssue" });
		dl.createEl("dd", { text: "적은 것만, 적은 순서대로" });
		dl.createEl("dt", { text: "exclude: TempTask" });
		dl.createEl("dd", { text: "그것만 빼고 전부" });
	}

	private renderRule(root: HTMLElement, rule: RuleDef, i: number): void {
		const total = this.plugin.settings.rules.length;
		const where = targetLabel(rule);
		const problem = this.ruleProblem(rule);
		// 리본에서 뺀 규칙은 목록만 봐서는 알 수 없다 — 편집을 열어야 보이면
		// 왜 리본에 안 나오는지 찾다가 시간을 버린다.
		const off = rule.ribbon ? "" : "  ·  리본 제외";

		const s = new Setting(root)
			.setName(rule.label || rule.name)
			.setDesc(
				problem
					? `⚠️ ${problem} — ${rule.tags.join(" · ")}  →  ${where}${off}`
					: `${rule.tags.join(" · ")}  →  ${where}${off}`
			)
			.setClass("qab-rule");
		if (problem) s.settingEl.addClass("qab-rule-broken");

		s.addToggle((t) =>
			t
				.setTooltip("사용")
				.setValue(rule.enabled)
				.onChange(async (v) => {
					rule.enabled = v;
					await this.plugin.saveSettings();
					this.display();
				})
		);
		s.addExtraButton((b) =>
			b
				.setIcon("chevron-up")
				.setTooltip("위로")
				.setDisabled(i === 0)
				.onClick(() => void this.move(i, -1))
		);
		s.addExtraButton((b) =>
			b
				.setIcon("chevron-down")
				.setTooltip("아래로")
				.setDisabled(i === total - 1)
				.onClick(() => void this.move(i, 1))
		);
		s.addExtraButton((b) =>
			b
				.setIcon("pencil")
				.setTooltip("편집")
				.onClick(() =>
					new RuleEditModal(
						this.app,
						rule,
						this.plugin.settings.rules,
						i,
						async (next) => {
							this.plugin.settings.rules[i] = next;
							await this.plugin.saveSettings();
							this.display();
						}
					).open()
				)
		);
		s.addExtraButton((b) =>
			b
				.setIcon("trash")
				.setTooltip("삭제")
				.onClick(() =>
					new ConfirmModal(this.app, {
						title: "규칙 삭제",
						body: `「${rule.label || rule.name}」 규칙을 삭제합니다. 되돌릴 수 없습니다 — 아래 「JSON 내보내기」로 백업해 둘 수 있습니다.`,
						cta: "삭제",
						onConfirm: async () => {
							this.plugin.settings.rules.splice(i, 1);
							await this.plugin.saveSettings();
							this.display();
						},
					}).open()
				)
		);
	}

	/**
	 * 규칙이 가리키는 자리가 아직 있는지. 없으면 그 이유를 돌려준다.
	 *
	 * 저장을 막지는 않는다 — 파일을 나중에 만들 수도 있고, 다른 볼트에서 가져온
	 * 설정일 수도 있다. 다만 눌러 보기 전에 알려는 준다. 지금은 폼을 다 채우고
	 * 추가를 누른 뒤에야 Notice 가 뜬다.
	 */
	private ruleProblem(rule: RuleDef): string {
		if (!rule.file || !rule.headings.length) return "";
		// 누를 때마다 가리키는 노트가 달라지는 규칙은 지금 검사할 대상이 없다.
		// 없는 것을 "없다"고 못 하니 조용히 넘긴다 — 실제로 못 찾으면 누를 때 알린다.
		if (isDynamicTarget(rule.file)) return "";
		const file = this.app.vault.getAbstractFileByPath(rule.file);
		if (!(file instanceof TFile)) return "파일이 없습니다";
		const options = headingsOf(this.app, file);
		const missing = rule.headings.filter((h) => !hasHeading(options, h.heading, h.level));
		if (missing.length) {
			// 여러 개 중 일부만 사라졌으면 어느 것인지 알려야 고칠 수 있다.
			return rule.headings.length > 1
				? `헤딩이 없습니다: ${missing.map((h) => h.heading).join(", ")}`
				: "헤딩이 없습니다";
		}
		return "";
	}

	private async move(i: number, delta: number): Promise<void> {
		const rules = this.plugin.settings.rules;
		const j = i + delta;
		if (j < 0 || j >= rules.length) return;
		[rules[i], rules[j]] = [rules[j], rules[i]];
		await this.plugin.saveSettings();
		this.display();
	}

	/** 볼트 사이 복사와 실험 전 백업용. */
	private renderPortability(root: HTMLElement): void {
		const details = root.createEl("details", { cls: "qab-io" });
		details.createEl("summary", { text: "JSON 내보내기 / 가져오기" });

		const ta = details.createEl("textarea", { cls: "qab-json" });
		ta.rows = 10;
		ta.value = JSON.stringify(this.plugin.settings, null, 2);

		new Setting(details)
			.addButton((b) =>
				b.setButtonText("현재 설정 불러오기").onClick(() => {
					ta.value = JSON.stringify(this.plugin.settings, null, 2);
				})
			)
			.addButton((b) =>
				b
					.setButtonText("이 JSON 적용")
					.setWarning()
					.onClick(() => {
						let parsed: unknown;
						try {
							parsed = JSON.parse(ta.value);
						} catch (e) {
							new Notice(`JSON 파싱 실패: ${e instanceof Error ? e.message : e}`);
							return;
						}
						// 규칙 하나 지우는 것보다 이쪽이 더 크게 잃는다 — 전부 갈아엎는다.
						const { settings, issues } = normalizeSettings(parsed);
						new ConfirmModal(this.app, {
							title: "설정 덮어쓰기",
							body: `지금 규칙 ${this.plugin.settings.rules.length}개를 지우고 ${settings.rules.length}개로 바꿉니다. 되돌릴 수 없습니다.`,
							cta: "적용",
							onConfirm: async () => {
								this.plugin.settings = settings;
								await this.plugin.saveSettings();
								this.display();
								new Notice(
									issues.length
										? `적용됨 (경고 ${issues.length}건: ${issues[0].message})`
										: "적용됨"
								);
							},
						}).open();
					})
			);
	}
}
