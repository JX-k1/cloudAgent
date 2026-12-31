import type { RequirementBrief } from "@/types";

export function needsFirmwarePins(b: RequirementBrief) {
  if (b.pinPlan) return !b.feasibility?.hardwareOnly && b.pinPlan.pins.length > 0;
  const text = [
    b.taskName,
    b.summary,
    b.taskDescription,
    b.userMessage,
    b.softwareRequirement,
    b.hardwareRequirement,
    ...(b.recommendations ?? []).map((item) => item.name),
  ].join(" ");
  return (
    !b.feasibility?.hardwareOnly &&
    /JL[- ]?17T/i.test(text) &&
    /玩具|桌宠|陪伴机器人|机械小狗|机器狗|机械狗|四足狗|四足机器人/.test(text) &&
    /双眼|左右眼|圆屏|GC9D01|舵机|触摸|表情|PWM/i.test(text)
  );
}
