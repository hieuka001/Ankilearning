export type SupportedLanguage = 'vi' | 'en';

export const SUPPORTED_LANGUAGES: { value: SupportedLanguage; label: string; speech: string }[] = [
  { value: 'vi', label: 'Tiếng Việt', speech: 'vi-VN' },
  { value: 'en', label: 'English', speech: 'en-US' },
];

const vietnamesePattern = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

export function normalizeLanguage(value?: string | null): SupportedLanguage {
  const clean = String(value || '').toLowerCase();
  if (clean.startsWith('en') || clean.includes('english') || clean.includes('anh')) return 'en';
  return 'vi';
}

export function detectTextLanguage(text: string, fallback: SupportedLanguage = 'vi'): SupportedLanguage {
  if (vietnamesePattern.test(text)) return 'vi';
  return fallback;
}

export function speechLanguageForText(text: string, preferred?: string | null) {
  const fallback = normalizeLanguage(preferred);
  const detected = detectTextLanguage(text, fallback);
  return SUPPORTED_LANGUAGES.find((language) => language.value === detected)?.speech || 'vi-VN';
}

export function speechRecognitionLanguage(preferred?: string | null) {
  const language = normalizeLanguage(preferred);
  return SUPPORTED_LANGUAGES.find((item) => item.value === language)?.speech || 'vi-VN';
}
