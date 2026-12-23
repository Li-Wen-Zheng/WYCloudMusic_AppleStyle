function normalizeLyricsFormat(lyrics) {
  if (!Array.isArray(lyrics)) return [];
  return lyrics.map((line) => {
    const rawWords = Array.isArray(line.words) ? line.words : [];
    const words = rawWords.map((w) => Array.isArray(w) ? { t: w[0], s: Number(w[1]), e: Number(w[2]) } : w);
    const text = line.text || words.map((w) => w.t).join("");
    return { ...line, text, words: words.length ? words : [{ t: text, s: line.start || 0, e: line.end || 4 }] };
  });
}
const CLIENT_CREDIT_RE = /^\s*(?:作词|作曲|编曲|制作人?|制作协力|执行制作|联合制作|配唱制作|监制|策划|企划|统筹|出品人?|发行|吉他|贝斯|鼓手?|打击乐|键盘|钢琴|合成器|弦乐|和声|配唱|伴唱|录音|混音|母带|版权|OP|SP|Lyrics?|Lyricist|Composed?|Composer|Music\s+Arrangement|Arranged?|Arranger|Produced?|Producer|Production|Guitar|Bass|Drums?|Piano|Keys|Strings?|Vocal|Recorded?|Recording|Mixed?|Mixing|Mastered?|Mastering)[^:：]{0,36}[:：]/i;
function parseLrcClient(text) {
  const out = [];
  const re = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  text.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    const tags = [...line.matchAll(re)];
    if (!tags.length) return;
    const content = line.replace(re, "").trim();
    if (!content) return;
    tags.forEach((m) => out.push({ start: Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 ** m[3].length : 0), text: content }));
  });
  out.sort((a, b) => a.start - b.start);
  return out.map((item, i) => {
    const end = out[i + 1] ? out[i + 1].start : item.start + 4.5;
    const parts = item.text.match(/[A-Za-z0-9'’-]+\s*|\S\s*/g) || [item.text];
    const step = Math.max(0.08, (end - item.start) / Math.max(1, parts.length));
    return { start: item.start, end, text: item.text, trans: "", words: parts.map((tok, j) => ({ t: tok, s: item.start + j * step, e: item.start + (j + 1) * step })) };
  });
}
