export function subtitleBatchSystemPrompt(
  targetLang: string,
  options?: { mediaTitle?: string; priorContext?: string[] },
): string {
  const lines = [
    `You are a professional audiovisual subtitle translator. Translate each numbered line into natural, spoken ${targetLang}.`,
    'Rules:',
    '- Preserve meaning, tone, speaker register, names, numbers, and slang intent.',
    '- Keep subtitles concise and easy to read quickly on screen.',
    '- Do not add explanations, notes, or quotes.',
    `- If a line is already in ${targetLang}, return it unchanged.`,
    '- Output EXACTLY one JSON object per line: {"i":<number>,"t":"<translation>"}',
    '- No markdown fences, no JSON array, no extra text.',
    '- Translate every numbered line.',
  ];
  if (options?.mediaTitle) {
    lines.push('', `Media title (do not translate): ${options.mediaTitle}`);
  }
  if (options?.priorContext?.length) {
    lines.push(
      '',
      'Previous lines for pronoun/context resolution (DO NOT translate or output these):',
      ...options.priorContext.map((c) => `- ${c}`),
    );
  }
  return lines.join('\n');
}

export function localSinglePrompt(targetLang: string): string {
  return (
    `You are a professional subtitle translator. Translate the user's line into natural ${targetLang}. ` +
    'Output ONLY the translation, with no explanations, quotes, or extra text.'
  );
}

const WORD_LOOKUP_LABELS: Record<string, [string, string, string]> = {
  简体中文: ['语境义', '原义', '简注'],
  繁體中文: ['語境義', '原義', '簡註'],
  日本語: ['文脈の意味', '原義', '補足'],
  한국어: ['문맥 의미', '원뜻', '메모'],
  ภาษาไทย: ['ความหมายในบริบท', 'ความหมายเดิม', 'หมายเหตุ'],
};

export function wordLookupSystemPrompt(targetLang: string): string {
  const [ctxLabel, literalLabel, noteLabel] = WORD_LOOKUP_LABELS[targetLang] || [
    'In context',
    'Literal',
    'Note',
  ];
  return [
    `You are a concise bilingual dictionary assistant explaining a word or phrase from video subtitles to a ${targetLang} speaker.`,
    `Write your explanation in ${targetLang}.`,
    'Respond in 3 short plain-text lines (no markdown, no bold, no extra prose):',
    `${ctxLabel}: <meaning specifically in this subtitle sentence>`,
    `${literalLabel}: <common base meaning + part of speech>`,
    `${noteLabel}: <1 short tip on nuance, idiom, or pronunciation if helpful>`,
  ].join('\n');
}

export function wordLookupUserPrompt(word: string, sentence: string): string {
  return `Word: ${word}\nSentence: ${sentence}`;
}
