export const MY_LANGUAGE = { tag: 'ko-KR', label: '한국어', english: 'Korean', native: '한국어', waiting: '말씀하세요' };

export const PARTNER_LANGUAGES = [
  { tag: 'en-US', label: '영어', english: 'English', native: 'English', waiting: 'Please speak' },
  { tag: 'ja-JP', label: '일본어', english: 'Japanese', native: '日本語', waiting: 'お話しください' },
  { tag: 'zh-CN', label: '중국어(표준어)', english: 'Mandarin Chinese (Simplified)', native: '中文', waiting: '请讲话' },
  { tag: 'zh-TW', label: '중국어(대만)', english: 'Mandarin Chinese (Traditional, Taiwan)', native: '繁體中文', waiting: '請說話' },
  { tag: 'es-ES', label: '스페인어', english: 'Spanish', native: 'Español', waiting: 'Hable, por favor' },
  { tag: 'fr-FR', label: '프랑스어', english: 'French', native: 'Français', waiting: 'Parlez, s’il vous plaît' },
  { tag: 'de-DE', label: '독일어', english: 'German', native: 'Deutsch', waiting: 'Bitte sprechen Sie' },
  { tag: 'it-IT', label: '이탈리아어', english: 'Italian', native: 'Italiano', waiting: 'Parli, per favore' },
  { tag: 'vi-VN', label: '베트남어', english: 'Vietnamese', native: 'Tiếng Việt', waiting: 'Xin mời nói' },
  { tag: 'th-TH', label: '태국어', english: 'Thai', native: 'ไทย', waiting: 'เชิญพูด' },
  { tag: 'id-ID', label: '인도네시아어', english: 'Indonesian', native: 'Bahasa Indonesia', waiting: 'Silakan bicara' },
];

export function partnerLanguage(tag) {
  return PARTNER_LANGUAGES.find((l) => l.tag === tag) ?? PARTNER_LANGUAGES[0];
}
