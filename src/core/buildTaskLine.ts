/** task 한 줄을 이루는 값들. 빈 문자열이면 그 칸을 넣지 않는다. */
export interface TaskLineParts {
	tag: string;
	/** `#gcal/…` 라우팅 태그 */
	gcal: string;
	text: string;
	/** "HH:MM" | "HH:MM-HH:MM" */
	time: string;
	/** Tasks 우선순위 이모지 */
	priority: string;
	id: string;
	/** ➕ 생성일 (YYYY-MM-DD) */
	created: string;
	start: string;
	due: string;
}

/**
 * 폼과 캡처 처리가 같이 쓰는 줄 조립. 두 경로가 같은 줄을 내야 한다.
 *
 * 태그 → gcal 라우팅 → 내용 순. tasks-gcal-sync 가 제목에서 #gcal/… 를 떼므로
 * 이벤트 제목은 내용만 남는다.
 * ⏰ 는 반드시 첫 필드 이모지 앞. 줄 끝에 두면 Tasks 가 뒤에서부터 벗기다
 * 멈춰 📅🛫 까지 설명으로 삼킨다(tasks-gcal-sync TaskLine.setTime 참고).
 */
export function buildTaskLine(p: TaskLineParts): string {
	const gcal = p.gcal ? `${p.gcal} ` : "";
	const parts = [`- [ ] ${p.tag} ${gcal}${p.text.trim() || "내용"}`];
	if (p.time) parts.push(`⏰ ${p.time}`);
	if (p.priority) parts.push(p.priority);
	if (p.id) parts.push(`🆔 ${p.id}`);
	if (p.created) parts.push(`➕ ${p.created}`);
	if (p.start) parts.push(`🛫 ${p.start}`);
	if (p.due) parts.push(`📅 ${p.due}`);
	return parts.join(" ");
}
