export type PasswordStrengthLevel = 0 | 1 | 2 | 3 | 4;

export interface PasswordStrengthResult {
  level: PasswordStrengthLevel;
  label: string;
  hint: string;
  /** 强度条点亮的分段数（1-4） */
  segments: number;
}

const COMMON_PASSWORDS = new Set([
  "123456",
  "1234567",
  "12345678",
  "123456789",
  "1234567890",
  "111111",
  "000000",
  "123123",
  "abc123",
  "qwerty",
  "qwerty123",
  "qazwsx",
  "1qaz2wsx",
  "1q2w3e4r",
  "password",
  "password1",
  "password12",
  "password123",
  "passw0rd",
  "admin",
  "admin123",
  "letmein",
  "welcome",
  "monkey",
  "dragon",
  "iloveyou",
  "sunshine",
  "princess",
  "football",
  "zaq12wsx",
]);

const SEQUENCES = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
];

function hasSequentialRun(value: string, minRun = 4): boolean {
  const lower = value.toLowerCase();
  return SEQUENCES.some((sequence) => {
    for (let i = 0; i <= sequence.length - minRun; i += 1) {
      const run = sequence.slice(i, i + minRun);
      const reversed = [...run].reverse().join("");
      if (lower.includes(run) || lower.includes(reversed)) return true;
    }
    return false;
  });
}

const LABELS = ["太短", "弱", "一般", "强", "很强"] as const;

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const value = password ?? "";
  if (!value) {
    return { level: 0, label: "", hint: "", segments: 0 };
  }

  const length = Array.from(value).length;
  if (length < 6) {
    return {
      level: 0,
      label: LABELS[0],
      hint: `还差 ${6 - length} 位，密码至少需要 6 位`,
      segments: 1,
    };
  }

  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasDigit = /\d/.test(value);
  const hasSymbol = /[^A-Za-z0-9]/.test(value);
  const classes = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;

  let score = 1;
  if (length >= 10) score += 1;
  if (classes >= 2) score += 1;
  if (classes >= 3) score += 1;
  if (length >= 12 && classes >= 3) score += 1;

  const lowerValue = value.toLowerCase();
  const weakPattern =
    COMMON_PASSWORDS.has(lowerValue) ||
    /(.)\1{2,}/.test(value) ||
    hasSequentialRun(value) ||
    (classes === 1 && length < 10);

  if (weakPattern) score = Math.min(score, 1);

  let level = Math.min(4, score) as PasswordStrengthLevel;
  // “很强”要求足够长且字符种类足够多
  if (level === 4 && (length < 12 || classes < 3)) level = 3;

  const missing: string[] = [];
  if (length < 12) missing.push("增加到 12 位以上");
  if (!hasUpper) missing.push("加入大写字母");
  if (!hasLower) missing.push("加入小写字母");
  if (!hasDigit) missing.push("加入数字");
  if (!hasSymbol) missing.push("加入符号");

  let hint: string;
  if (weakPattern) {
    hint = "避免常见密码、连续字符或重复字符";
  } else if (level === 4) {
    hint = "强度很好，请妥善保管";
  } else if (missing.length) {
    hint = missing.slice(0, 2).join("、");
  } else {
    hint = "继续增加长度可进一步提升强度";
  }

  return {
    level,
    label: LABELS[level],
    hint,
    segments: Math.max(1, level),
  };
}
