// One-time fixes of data already saved on a device. Each runs once (recorded in settings.migrations).
const MOUNJARO = '穆峰达（替尔泊肽，Mounjaro）';

/** Wrong or incomplete Chinese names for Mounjaro -> brand + generic name as printed on the Chinese box. */
export function fixMounjaroText(text) {
  return String(text)
    .replace(/美株丽(（或[:：]\s*Mounjaro）)?/g, MOUNJARO)
    .replace(/替尔泊肽\s*[（(]\s*Mounjaro\s*[）)]/g, MOUNJARO);
}

const MIGRATIONS = [
  {
    id: 'mounjaro-name-20261214',
    run(settings) {
      const memos = (settings.memos ?? []).map((m) => {
        const zh = m.tr?.['zh-CN'];
        const fixed = zh ? fixMounjaroText(zh) : zh;
        return fixed === zh ? m : { ...m, tr: { ...m.tr, 'zh-CN': fixed } };
      });
      const hasLine = String(settings.glossary ?? '').split(/\r?\n/).some((l) => /^\s*마운자로\s*=/.test(l));
      const glossary = hasLine ? settings.glossary : `${settings.glossary ? `${String(settings.glossary).trimEnd()}\n` : ''}마운자로 = ${MOUNJARO}`;
      return { ...settings, memos, glossary };
    },
  },
];

/** Returns the settings with every not-yet-applied migration applied (same object when nothing is pending). */
export function applyMigrations(settings) {
  const done = new Set(settings.migrations ?? []);
  let out = settings;
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    out = { ...m.run(out), migrations: [...(out.migrations ?? []), m.id] };
  }
  return out;
}
