// Per-account settings: what the page is about, what to post and when.

export const LANGUAGES = {
  hi: "Hindi (Devanagari)",
  hinglish: "Hinglish (Hindi in English letters)",
  en: "English",
  mr: "Marathi (Devanagari)",
};

export const TONES = ["emotional", "motivational", "devotional", "friendly", "funny", "professional", "romantic-poetic"];

export const POST_STYLES = {
  quote: "Short quote / shayari on a picture",
  tip: "One useful tip or fact",
  question: "A question that invites comments",
};

export const DEFAULTS = {
  about: "",
  audience: "",
  language: "hi",
  tone: "emotional",
  style: "quote",
  timezone: "Asia/Kolkata",
  approval: false,
  days: [0, 1, 2, 3, 4, 5, 6],
  slots: [
    { time: "09:00", kind: "image", topic: "" },
    { time: "18:00", kind: "reel", topic: "" },
  ],
  brand: {
    watermark: "",
    color: "#FFC93C",
    hashtags: "",
    cta: "",
  },
  avoid: "",
};

export const PRESETS = {
  "hindi-quotes": {
    label: "Hindi quotes & shayari (like Baat Zindagi Ki)",
    settings: {
      about: "Hindi quotes about life, motivation, family and devotion",
      audience: "Hindi-speaking adults in India",
      language: "hi", tone: "emotional", style: "quote",
      slots: [
        { time: "06:00", kind: "reel", topic: "good morning + devotion (Bhagwan)" },
        { time: "09:00", kind: "image", topic: "motivation" },
        { time: "12:00", kind: "reel", topic: "life lessons" },
        { time: "15:00", kind: "image", topic: "respect for parents and family" },
        { time: "18:00", kind: "reel", topic: "sad / emotional shayari" },
        { time: "21:00", kind: "image", topic: "good night + devotion (Bhagwan)" },
      ],
    },
  },
  "tips-business": {
    label: "Tips for a business / service page",
    settings: {
      language: "hinglish", tone: "friendly", style: "tip",
      slots: [
        { time: "10:00", kind: "image", topic: "one practical tip" },
        { time: "19:00", kind: "reel", topic: "3 quick tips" },
      ],
    },
  },
};

const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, max);

function validTz(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Merge user input over defaults and reject anything malformed. Returns { settings, errors }. */
export function normalizeSettings(input = {}) {
  const errors = [];
  const s = structuredClone(DEFAULTS);
  const i = input || {};
  s.about = clean(i.about ?? s.about, 600);
  s.audience = clean(i.audience ?? s.audience, 200);
  s.avoid = clean(i.avoid ?? s.avoid, 300);
  if (i.language !== undefined) {
    if (LANGUAGES[i.language]) s.language = i.language;
    else errors.push("Unknown language");
  }
  if (i.tone !== undefined) {
    if (TONES.includes(i.tone)) s.tone = i.tone;
    else errors.push("Unknown tone");
  }
  if (i.style !== undefined) {
    if (POST_STYLES[i.style]) s.style = i.style;
    else errors.push("Unknown post style");
  }
  if (i.timezone !== undefined) {
    if (validTz(i.timezone)) s.timezone = i.timezone;
    else errors.push("Unknown time zone");
  }
  s.approval = i.approval === undefined ? s.approval : Boolean(i.approval);
  if (Array.isArray(i.days)) {
    s.days = [...new Set(i.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (!s.days.length) errors.push("Pick at least one day");
  }
  if (Array.isArray(i.slots)) {
    const seen = new Set();
    s.slots = [];
    for (const raw of i.slots.slice(0, 12)) {
      const time = clean(raw?.time, 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
        errors.push(`Bad time "${time}"`);
        continue;
      }
      if (seen.has(time)) {
        errors.push(`Time ${time} is listed twice`);
        continue;
      }
      seen.add(time);
      s.slots.push({ time, kind: raw?.kind === "reel" ? "reel" : "image", topic: clean(raw?.topic, 120) });
    }
    s.slots.sort((a, b) => a.time.localeCompare(b.time));
    if (s.slots.length > 10) errors.push("At most 10 posts a day");
  }
  const b = i.brand || {};
  s.brand.watermark = clean(b.watermark ?? s.brand.watermark, 40);
  s.brand.hashtags = clean(b.hashtags ?? s.brand.hashtags, 400);
  s.brand.cta = clean(b.cta ?? s.brand.cta, 200);
  if (b.color !== undefined) {
    if (/^#[0-9a-fA-F]{6}$/.test(b.color)) s.brand.color = b.color;
    else errors.push("Colour must look like #FFC93C");
  }
  return { settings: s, errors };
}

/** Can the account start posting? */
export function readiness(s) {
  const missing = [];
  if (!s.about) missing.push("what the page is about");
  if (!s.slots?.length) missing.push("at least one posting time");
  return missing;
}
