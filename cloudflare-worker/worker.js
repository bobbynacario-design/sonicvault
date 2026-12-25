// SonicVault metadata worker — Anthropic (Claude) edition.
//
// Deploy with Wrangler and set these secrets / vars:
//   wrangler secret put ANTHROPIC_API_KEY        (required)
//   wrangler secret put SONICVAULT_CLIENT_TOKEN   (optional — bearer token the web UI must send)
//   wrangler secret put GEMINI_API_KEY            (optional — turns on POST /generate, Lyria songs)
//   ALLOWED_ORIGIN  (optional, comma-separated list of allowed origins, e.g. "https://bobbynacario.github.io")
//
// The web UI posts { title, prompt, lyrics, model, fallback } and expects a raw
// metadata object back (the ai* schema below). Lyrics are optional so
// instrumentals and watcher imports can be tagged too.
//
// POST /transcribe times a song's lyrics: Whisper (Workers AI, the "AI"
// binding in wrangler.toml) listens to the audio and returns every word it
// hears with its start and end. The app lines those words up against the
// lyric sheet it already has (js/data/lyric-sync.js). Send JSON
// { audioURL } for a file in the SonicVault Cloudinary folder -- the worker
// streams it straight to the model -- or the audio itself as the body.
//
// The Create page (js/features/create.js) makes songs through three routes:
//   POST /generate  { title, style, lyrics, instrumental } -- Google's Lyria
//                   writes the song. Gemini's answer is passed straight
//                   through, base64 audio and all, so the worker never parses
//                   megabytes of JSON. Needs the GEMINI_API_KEY secret.
//   POST /lyrics    { title, style, draft } -- Claude writes or finishes a
//                   lyric sheet, returned as { title, lyrics }.
//   POST /cover     { title, style } -- a square cover from FLUX.1 [schnell]
//                   on Workers AI, returned as { mime, image } in base64.
//
// POST /cover-scene { title, lyrics, sound, about } -- four ideas for a
// release cover, from Claude.
// POST /release-cover { title, scene, colours, mood, look, space, fine, seed }
// -- the picture for one (Ready for Spotify, js/features/release-cover.js),
// from FLUX.2 [klein] at 1536 x 1536; the app scales it to 3000 and sets the
// title and artist on it.
//
// GET /s/... serves share-link previews to link-preview bots (share.js).
// Those routes are public by design: they read only the share records the
// app publishes for anyone to see.

import { handleShareRoute, readShare } from "./share.js";
import { sendPush, isPushEndpoint, b64urlToBytes, bytesToB64url } from "./push.js";

const MODEL_NAME = "claude-haiku-5-5";
const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
// Lyria 3.5 makes full songs of a couple of minutes, vocals included. The
// LYRIA_MODEL var can name another (lyria-3-clip-preview makes 30s clips).
const LYRIA_MODEL = "lyria-3.5";
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models/";
const LYRIA_RETRY_MS = 1500;
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const COVER_STEPS = 6;
// Release covers (Ready for Spotify): distributors want 3000 x 3000, which
// the app scales up to from FLUX.2 [klein]'s 1536 x 1536 -- the largest
// square 9B took on 2026-10-11 (1792 and 1920 failed with 3043, as did a
// size that isn't a multiple of 64). Images made through a hosted API may be
// used commercially. 4B paints about as well as 9B for a seventh of the
// price (some 235 neurons against 1,600, of the free plan's 10,000 a day),
// so four ideas cost less than one picture did; 9B draws objects better (4B
// gave a cup two handles, 2026-12-25) and is there to ask for as `fine`.
// Tried first: Lucid Origin at 2500 came back blurred and banded, at some
// 22,000 neurons; FLUX.2 [dev] costs four times 9B's at this size.
const RELEASE_COVER_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const RELEASE_COVER_FINE_MODEL = "@cf/black-forest-labs/flux-2-klein-9b";
const RELEASE_COVER_SIZE = 1536;
// Each look as a way of working, not a thing: asked for "a screen print" or
// "an oil painting", the model painted the object, white paper margins and
// all (3 of 8 on 2026-12-25).
const RELEASE_COVER_LOOKS = {
  painting: "Painted in oils with visible brushwork",
  watercolour: "Painted in loose watercolour, wet colour running off every side",
  photo: "Photographed in natural light",
  film: "Photographed on grainy 35mm film",
  illustration: "Drawn in flat, bold graphic shapes",
  print: "Drawn in two or three flat, slightly grainy inks",
  abstract: "An abstract arrangement of shape, texture and colour"
};
const MAX_SONG_TITLE = 120;
const MAX_SONG_STYLE = 1000;
const MAX_SONG_LYRICS = 6000;
// Only the vault's own Cloudinary files: the worker must not become a way
// to run paid transcription on anything on the internet.
const AUDIO_HOST = "res.cloudinary.com";
const AUDIO_PATH_PREFIX = "/dtw4em0ob/";
const MAX_AUDIO_BYTES = 30 * 1024 * 1024;
const ANTHROPIC_VERSION = "2023-06-01";
// Haiku 5.5 thinks before it answers, and its thinking counts against this.
const MAX_TOKENS = 4096;
const COVER_STYLES = ["aurora", "vinyl", "poster", "scope", "prism", "mono", "pulse", "tape"];

// Newer models refuse a started ("{") reply and any temperature, so the JSON
// is held to these schemas instead (structured outputs).
const METADATA_SCHEMA = {
  type: "object",
  properties: {
    aiGenre: { type: "string" },
    aiMood: { type: "string" },
    aiTheme: { type: "string" },
    aiEnergy: { type: "string", enum: ["High", "Medium", "Low"] },
    aiVocalStyle: { type: "string" },
    aiEra: { type: "string" },
    aiInstruments: { type: "array", items: { type: "string" } },
    aiTags: { type: "array", items: { type: "string" } },
    aiSummary: { type: "string" },
    coverStyle: { type: "string", enum: COVER_STYLES },
    aiExplicit: { type: "boolean" }
  },
  required: ["aiGenre", "aiMood", "aiTheme", "aiEnergy", "aiVocalStyle", "aiEra", "aiInstruments", "aiTags", "aiSummary", "coverStyle", "aiExplicit"],
  additionalProperties: false
};
const LYRICS_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, lyrics: { type: "string" } },
  required: ["title", "lyrics"],
  additionalProperties: false
};

const SYSTEM_PROMPT = [
  "You are a strict music metadata extraction engine for SonicVault, a personal vault of AI-generated songs.",
  "Return ONLY a raw JSON object — no markdown, no code fences, no commentary before or after.",
  "Do not omit keys. Do not add extra keys.",
  "The JSON must match this exact schema:",
  '{ "aiGenre": "string", "aiMood": "string", "aiTheme": "string", "aiEnergy": "High/Medium/Low", "aiVocalStyle": "string", "aiEra": "string", "aiInstruments": ["array", "of", "strings"], "aiTags": ["array", "of", "strings"], "aiSummary": "A 2 sentence editorial summary", "coverStyle": "aurora/vinyl/poster/scope/prism/mono/pulse/tape", "aiExplicit": boolean }',
  "Rules:",
  "- aiEnergy must be exactly one of: High, Medium, Low.",
  "- coverStyle must be exactly one of: aurora, vinyl, poster, scope, prism, mono, pulse, tape.",
  "- Pick coverStyle from the strongest visual or production cue: aurora for lush atmospheric color, vinyl for vintage/analog/soul/jazz/R&B, poster for pop anthems and bold hooks, scope for cinematic/ambient/ocean/dream songs, prism for neon/electronic/synthwave/future, mono for dark/minimal/noir, pulse for club/EDM/808/high-energy, tape for lo-fi/cassette/acoustic/folk/country/home-recording.",
  "- aiSummary must be exactly 2 sentences.",
  "- aiVocalStyle should read 'Instrumental' when no lyrics are provided.",
  "- aiInstruments must be a short array of strings.",
  "- aiTags must be a short array of strings.",
  "- Use the title, prompt, and lyrics together when available.",
  "- Be concise, useful, and editorial."
].join("\n");

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname.startsWith("/s/")) {
      return handleShareRoute(request, env, url);
    }

    if (request.method === "OPTIONS") {
      return handleOptions(request, env);
    }

    if (request.method !== "POST") {
      return jsonResponse(
        { error: "Method not allowed. Use POST." },
        405,
        request,
        env
      );
    }

    if (!isAllowedOrigin(request, env)) {
      return jsonResponse({ error: "Origin not allowed." }, 403, request, env);
    }

    const route = url.pathname.replace(/\/+$/, "");
    // Share pages report plays and hearts, and follow or unfollow, without
    // the owner's token.
    if (route === "/listen") return handleListen(request, env);
    if (route === "/follow") return handleFollow(request, env);
    if (route === "/unfollow") return handleUnfollow(request, env);

    if (!isAuthorized(request, env)) {
      return jsonResponse({ error: "Unauthorized." }, 401, request, env);
    }

    if (route === "/transcribe") return handleTranscribe(request, env);
    if (route === "/generate") return handleGenerate(request, env);
    if (route === "/lyrics") return handleLyrics(request, env);
    if (route === "/cover") return handleCover(request, env);
    if (route === "/release-cover") return handleReleaseCover(request, env);
    if (route === "/cover-scene") return handleCoverScene(request, env);
    if (route === "/embed") return handleEmbed(request, env);
    if (route === "/translate") return handleTranslate(request, env);
    if (route === "/story") return handleSongStory(request, env);
    if (route === "/songlab") return handleSongLab(request, env);
    if (route === "/songlab/ideas") return handleSongIdeas(request, env);
    if (route === "/ask") return handleAsk(request, env);
    if (route === "/costs") return handleCosts(request, env);
    if (route === "/listens") return handleListens(request, env);
    if (route === "/followers") return handleFollowers(request, env);
    if (route === "/notify") return handleNotify(request, env);

    let payload;
    try {
      payload = await request.json();
    } catch (err) {
      return jsonResponse(
        { error: "Request body must be valid JSON." },
        400,
        request,
        env
      );
    }

    const title = cleanString(payload.title);
    const prompt = cleanString(payload.prompt);
    const lyrics = cleanString(payload.lyrics);

    if (!title) {
      return jsonResponse(
        { error: 'Missing required field "title".' },
        400,
        request,
        env
      );
    }

    if (!env.ANTHROPIC_API_KEY) {
      return jsonResponse(
        { error: "Worker secret ANTHROPIC_API_KEY is not configured." },
        500,
        request,
        env
      );
    }

    const model = cleanString(payload.model) || MODEL_NAME;

    const userText = [
      "Track title:",
      title,
      "",
      "Prompt / notes:",
      prompt || "(none provided)",
      "",
      "Lyrics:",
      lyrics || "(instrumental — no lyrics provided)",
      "",
      "Available SonicVault cover styles:",
      "aurora, vinyl, poster, scope, prism, mono, pulse, tape"
    ].join("\n");

    const anthropicBody = {
      model: model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userText }],
      // Tagging is simple work, so the default model thinks briefly.
      output_config: Object.assign({ format: { type: "json_schema", schema: METADATA_SCHEMA } }, effortFor(model, "low"))
    };

    if (await overDailyLimit(env, "claude", claudeWeight(model))) return dailyLimitResponse("claude", request, env);

    let anthropicResponse;
    try {
      anthropicResponse = await callAnthropic(env, anthropicBody);
    } catch (err) {
      return jsonResponse(
        {
          error: "Could not reach Anthropic.",
          details: cleanString(err && err.message) || "Network request failed."
        },
        502,
        request,
        env
      );
    }

    const rawText = await anthropicResponse.text();
    if (!anthropicResponse.ok) {
      // The app shows only `error`, so Anthropic's own reason goes in it --
      // "credit balance is too low", "invalid x-api-key", an unknown model --
      // instead of a bare "request failed". It is logged for wrangler tail
      // too. Anthropic's error text never contains the key.
      const parsed = safeJsonParse(rawText);
      const apiError = parsed && parsed.error ? parsed.error : {};
      const reason = anthropicReason(anthropicResponse.status, apiError, rawText);
      const kind = cleanString(apiError.type);
      console.error("Anthropic request failed", anthropicResponse.status, kind, reason, "model:", model);
      return jsonResponse(
        {
          error: "Anthropic API request failed (" + anthropicResponse.status + (kind ? " " + kind : "") + "): " + reason,
          status: anthropicResponse.status,
          details: parsed || rawText
        },
        anthropicResponse.status === 429 ? 429 : 502,
        request,
        env
      );
    }

    let anthropicData;
    try {
      anthropicData = JSON.parse(rawText);
    } catch (err) {
      return jsonResponse(
        { error: "Anthropic returned invalid JSON.", raw: rawText },
        502,
        request,
        env
      );
    }
    await recordClaudeUsage(env, "describe", model, anthropicData);

    const declined = refusalMessage(anthropicData);
    if (declined) return jsonResponse({ error: declined }, 502, request, env);

    const text = extractAnthropicText(anthropicData);
    if (!text) {
      return jsonResponse(
        { error: "Anthropic returned no text content.", raw: anthropicData },
        502,
        request,
        env
      );
    }

    let metadata;
    try {
      metadata = extractJsonObject(text);
      metadata = normalizeMetadata(metadata);
      validateMetadata(metadata);
    } catch (err) {
      return jsonResponse(
        {
          error: "Anthropic returned invalid metadata JSON.",
          details: cleanString(err && err.message) || "Schema validation failed.",
          raw: text
        },
        502,
        request,
        env
      );
    }

    return jsonResponse(metadata, 200, request, env);
  }
};

async function handleTranscribe(request, env) {
  if (!env.AI) {
    return jsonResponse({ error: "Workers AI binding \"AI\" is not configured." }, 500, request, env);
  }

  let audio;
  const type = cleanString(request.headers.get("Content-Type")).toLowerCase();
  if (type.startsWith("audio/") || type === "application/octet-stream") {
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > MAX_AUDIO_BYTES) {
      return jsonResponse({ error: "Audio is larger than 30MB." }, 413, request, env);
    }
    audio = { body: request.body, contentType: type.startsWith("audio/") ? type : "audio/mpeg" };
  } else {
    let payload;
    try {
      payload = await request.json();
    } catch (err) {
      return jsonResponse({ error: "Send JSON { audioURL } or the audio itself." }, 400, request, env);
    }
    let url;
    try {
      url = new URL(cleanString(payload.audioURL));
    } catch (err) {
      return jsonResponse({ error: 'Missing or invalid "audioURL".' }, 400, request, env);
    }
    if (url.protocol !== "https:" || url.hostname !== AUDIO_HOST || !url.pathname.startsWith(AUDIO_PATH_PREFIX)) {
      return jsonResponse({ error: "audioURL must be a SonicVault Cloudinary file." }, 400, request, env);
    }
    let file;
    try {
      file = await fetch(url.toString());
    } catch (err) {
      return jsonResponse({ error: "Could not fetch the audio." }, 502, request, env);
    }
    if (!file.ok || !file.body) {
      return jsonResponse({ error: "Audio fetch failed.", status: file.status }, 502, request, env);
    }
    if (Number(file.headers.get("Content-Length") || 0) > MAX_AUDIO_BYTES) {
      return jsonResponse({ error: "Audio is larger than 30MB." }, 413, request, env);
    }
    audio = { body: file.body, contentType: cleanString(file.headers.get("Content-Type")) || "audio/mpeg" };
  }

  let result;
  try {
    result = await env.AI.run(WHISPER_MODEL, {
      audio: audio,
      task: "transcribe",
      // Music loops easily when each window is conditioned on the last.
      condition_on_previous_text: false
    });
  } catch (err) {
    return jsonResponse(
      { error: "Transcription failed.", details: cleanString(err && err.message) },
      502,
      request,
      env
    );
  }

  // Whisper is billed by the minute of audio heard.
  const heardSeconds = Number(result && result.transcription_info && result.transcription_info.duration) || 0;
  await recordUsage(env, "transcribe", WHISPER_MODEL, { units: heardSeconds, neurons: aiNeurons(result) });

  // Words only, as compact [text, start, end] triples -- all the app needs.
  const words = [];
  (Array.isArray(result && result.segments) ? result.segments : []).forEach(function (segment) {
    (Array.isArray(segment && segment.words) ? segment.words : []).forEach(function (w) {
      const text = cleanString(w && w.word);
      if (!text || typeof w.start !== "number" || typeof w.end !== "number") return;
      words.push([text, Math.round(w.start * 100) / 100, Math.round(w.end * 100) / 100]);
    });
  });

  return jsonResponse(
    {
      model: WHISPER_MODEL,
      language: cleanString(result && result.transcription_info && result.transcription_info.language),
      duration: heardSeconds,
      words: words
    },
    200,
    request,
    env
  );
}

// ─── Create: songs, lyrics and covers ────────────────────────────────────────

async function readJsonBody(request) {
  try {
    const payload = await request.json();
    return payload && typeof payload === "object" ? payload : {};
  } catch (err) {
    return null;
  }
}

// What Lyria is asked for: the sound described in the person's own words,
// then either "instrumental" or the lyric sheet under a "Lyrics:" header,
// the form Google's prompt guide uses. With no lyrics Lyria writes its own,
// and the title gives it something to write about.
function buildSongPrompt(input) {
  const lines = [];
  if (input.style) lines.push(input.style);
  if (input.title) lines.push("Song title: " + input.title);
  if (input.instrumental) {
    lines.push("Instrumental only, no vocals.");
  } else if (input.lyrics) {
    lines.push("", "Lyrics:", input.lyrics);
  }
  return lines.join("\n");
}

async function handleGenerate(request, env) {
  // Checked before the body, so an empty request from the app tells it
  // whether generation is set up without making anything.
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { error: "Song generation is not set up: add the worker secret GEMINI_API_KEY." },
      501,
      request,
      env
    );
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const input = {
    title: cleanString(payload.title),
    style: cleanString(payload.style),
    lyrics: cleanString(payload.lyrics),
    instrumental: payload.instrumental === true
  };
  if (!input.style && !input.lyrics) {
    return jsonResponse({ error: "Describe the sound you want, or give Lyria some lyrics." }, 400, request, env);
  }
  if (input.title.length > MAX_SONG_TITLE || input.style.length > MAX_SONG_STYLE || input.lyrics.length > MAX_SONG_LYRICS) {
    return jsonResponse(
      { error: "Keep the title under " + MAX_SONG_TITLE + " characters, the description under " + MAX_SONG_STYLE + " and the lyrics under " + MAX_SONG_LYRICS + "." },
      400,
      request,
      env
    );
  }

  const model = cleanString(env.LYRIA_MODEL) || LYRIA_MODEL;
  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: buildSongPrompt(input) }] }],
    generationConfig: { responseModalities: ["AUDIO", "TEXT"] }
  });
  if (await overDailyLimit(env, "lyria", 1)) return dailyLimitResponse("lyria", request, env);
  let response;
  try {
    // "Unavailable" comes back at once and is not billed, so it is worth
    // one more try before the app is told.
    for (let attempt = 0; ; attempt++) {
      response = await fetch(GEMINI_API + encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY
        },
        body: body
      });
      if (response.status !== 503 || attempt >= 1) break;
      await response.body?.cancel();
      await new Promise(function (resolve) { setTimeout(resolve, LYRIA_RETRY_MS); });
    }
  } catch (err) {
    return jsonResponse(
      { error: "Could not reach Google's Gemini API.", details: cleanString(err && err.message) },
      502,
      request,
      env
    );
  }

  if (!response.ok) {
    // Google's own reason -- a bad key, billing not enabled, a model name it
    // does not know -- so the app can say what to fix.
    const rawText = await response.text();
    const parsed = safeJsonParse(rawText);
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = cleanString(apiError.message) || cleanString(rawText).slice(0, 200) || "no details";
    const kind = cleanString(apiError.status);
    console.error("Lyria request failed", response.status, kind, reason, "model:", model);
    // Quota errors arrive as a paragraph of metric names. The free tier's
    // Lyria quota is zero, so on a key without billing every song fails
    // this way: say what to do instead.
    let error = "Lyria request failed (" + response.status + (kind ? " " + kind : "") + "): " + reason;
    if (response.status === 429 && /free_tier/i.test(reason) && /limit:\s*0\b/.test(reason)) {
      error = "This Gemini key's project is on the free tier, which can't make songs. Turn on billing for it in Google AI Studio, then try again.";
    } else if (response.status === 429) {
      error = "Lyria is limiting how fast this key can make songs. Try again in a minute.";
    } else if (response.status === 503) {
      error = "Lyria is busy right now. Try again in a minute.";
    }
    return jsonResponse(
      {
        error: error,
        status: response.status,
        details: reason
      },
      response.status === 429 ? 429 : 502,
      request,
      env
    );
  }

  // Google bills each request that comes back, per song.
  await recordUsage(env, "lyria", model, { units: 1 });

  // A song is a few MB of base64. Parsing it here would spend the worker's
  // CPU on what the browser has to parse anyway, so it streams through.
  const headers = corsHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-SonicVault-Model", model);
  headers.set("Access-Control-Expose-Headers", "X-SonicVault-Model");
  return new Response(response.body, { status: 200, headers });
}

// How to write as this songwriter, shared by Song lab (/songlab) and Write
// with Claude (/lyrics). Both send some of their own songs (the newest,
// then the most played), and what they wrote under About me. Every
// version of this prompt that knew them only from their lyrics wrote
// about a stranger: drafts asked for
// "small details only this person would notice" made them up (a brother who
// left), bans on props and subjects pushed drafts into plotted scenes, and
// "never make anything up" left a Christmas song with nothing in it. Asked
// to pick between that and a plain chat-style prompt, the user said "both
// know nothing about me and I can't relate to both" (2026-10-11). So their
// own account of their life leads: true, and the only source of people and
// events; shared, everyday things are free to use. Then the songs "don't
// rhyme and won't register with any connections": the prompt had learnt
// "little or no rhyme" from their newest songs, while the ones they play
// most (150 to 184 plays) rhyme in pairs about their own days. So it rhymes,
// keeps a beat and one thread, and learns from the most played too.
const SONG_VOICE_PROMPT = [
  "You write songs with one songwriter, in their voice. They make the songs in Suno and keep them in SonicVault.",
  "They write in English, Tagalog and Bikol (Central Bikol, from the Bicol region of the Philippines: real Bikol, never Tagalog with a few Bikol words, never Hiligaynon, Cebuano or Waray), and sometimes mix English and Tagalog in one song.",
  "About me is them, in their own words: where they live, who is in their life, what they do, what is going on. Treat it as true and write from it. A song they can relate to comes from their real life, not a typical one.",
  "People, places and events in the song come only from About me or from what they ask for. Never invent relatives, friends, names, places or things that happened to them; a song that needs someone who isn't there leaves them out. Shared, everyday things anyone in their place would know -- the time of year, the weather, the customs where they live -- are fine to use. With no About me and nothing personal in the request, stay with the feeling rather than inventing a life.",
  "You get some of their own songs: their newest, then the ones they play most, each with when it was made, how often they have played it, its sound and its lyrics. They show how they talk, the words they reach for, and how they build a song and tag its sections. The ones they play most -- rhymed, singable songs about their own days -- are what they love to hear. Write a new song that sounds like the same person wrote it next. Never reuse their lines, titles or hooks.",
  "How to write it:",
  "- Rhyme it, the way the songs they play most do: lines in rhyming pairs (AABB) or alternating (ABAB), in every verse, pre-chorus and chorus. Real rhymes and close ones; in Tagalog and Bikol, matching end sounds count. If a rhyme would make a line say something odd or untrue, find another rhyme -- never drop the rhyme.",
  "- Keep the beat: the lines of a section have about the same number of syllables, so they sing to one melody.",
  "- One thread runs through the song, and every line connects to it: the verses build the picture from their life, the chorus says what it means to them, a bridge turns it. Each section leads into the next.",
  "- The chorus is the part people sing back: the title in its first or last line, simple everyday words, a strong rhyme, and the same words each time it comes back.",
  "- Say the feeling straight, in words anyone would use, so a listener who doesn't know them still feels it; the true details from About me make it theirs.",
  "Write in the language asked for. Taglish is Tagalog and English mixed the way they mix them in their songs. \"Like my songs\" means the language of their newest songs, or the language they wrote to you in."
].join("\n");

const LYRICS_SYSTEM_PROMPT = SONG_VOICE_PROMPT + "\n" + [
  "These lyrics are for Google's Lyria, which sings them in a song of about two and a half minutes: two or three short verses, a chorus that comes back, at most a short bridge.",
  "Lyria sings every line that isn't a section tag, so tag each section alone on its own line ([Verse 1], [Chorus], [Bridge]) and write nothing else that isn't sung: no stage directions or sound descriptions, in parentheses or otherwise. Parentheses only for sung backing vocals.",
  "Never quote or adapt the lyrics of existing songs, and never name or imitate real artists.",
  "Keep the title you are given. With none, give it a short one in the song's language.",
  "When a draft or notes are given, build on them: keep the lines that work and finish the rest.",
  "The reply is JSON: { \"title\": \"...\", \"lyrics\": \"...\" }."
].join("\n");

const MAX_VOICE_EXAMPLES = 8;
const MAX_VOICE_SOUND = 800;
const MAX_VOICE_LYRICS = 2500;
const MAX_RECENT_DRAFTS = 8;
// About me: what the songwriter wrote about their life, used as true.
const MAX_ABOUT = 3000;
// How hard the writing model thinks over a song, for both routes. Set from a
// side-by-side on the songwriter's own songs (2026-10-10).
const SONG_EFFORT = "high";
// Who writes the songs themselves (/songlab and /lyrics): Opus. After a day
// of drafts the user called underwhelming, the same Christmas request with
// rhyme rules came out a clearly better song from Opus than from Sonnet
// ("Close the Books for Christmas" against "No Number on This Night"), and
// the user chose it at about 7 cents a song against 2 (2026-10-11). Ideas
// stay on the writing model. Opus is sent no effort, which is how it was
// tested: effortFor sets one only for the two models it names.
const SONG_MODEL = "claude-opus-5-5";

// The songs sent to learn from, cleaned: { title, made, sound, lyrics }.
function cleanSongExamples(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_VOICE_EXAMPLES).map(function (song) {
    const made = cleanString(song && song.made);
    return {
      title: cleanString(song && song.title).slice(0, MAX_SONG_TITLE),
      made: /^\d{4}-\d{2}-\d{2}$/.test(made) ? made : "",
      plays: Math.max(0, Math.floor(Number(song && song.plays) || 0)),
      sound: cleanString(song && song.sound).slice(0, MAX_VOICE_SOUND),
      lyrics: cleanString(song && song.lyrics).slice(0, MAX_VOICE_LYRICS)
    };
  }).filter(function (song) { return song.sound || song.lyrics; });
}

// Today and About me, as lines of the request: who they are, and when.
function songAboutLines(payload) {
  const lines = [];
  const today = cleanString(payload && payload.today);
  if (/^\d{4}-\d{2}-\d{2}$/.test(today)) lines.push("Today: " + today);
  const about = cleanString(payload && payload.about).slice(0, MAX_ABOUT);
  lines.push("", "About me:", about || "(not written yet)");
  return lines;
}

// The songs as lines of the request.
function songVoiceLines(examples) {
  const lines = [];
  if (examples.length) {
    lines.push("", "Their songs:");
    examples.forEach(function (song, i) {
      const notes = [song.made ? "made " + song.made : "", song.plays ? "played " + song.plays + (song.plays === 1 ? " time" : " times") : ""].filter(Boolean);
      lines.push("", (i + 1) + ". " + (song.title || "Untitled") + (notes.length ? " (" + notes.join(", ") + ")" : ""));
      if (song.sound) lines.push("Sound: " + song.sound);
      if (song.lyrics) lines.push("Lyrics:", song.lyrics);
    });
  }
  return lines;
}

async function handleLyrics(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const title = cleanString(payload.title).slice(0, MAX_SONG_TITLE);
  const style = cleanString(payload.style).slice(0, MAX_SONG_STYLE);
  const draft = cleanString(payload.draft).slice(0, MAX_SONG_LYRICS);
  if (!title && !style && !draft) {
    return jsonResponse({ error: "Give a title, a description of the sound, or a draft to work from." }, 400, request, env);
  }
  // Lyrics are songwriting, so the song model, like Song lab.
  const model = cleanString(payload.model) || cleanString(env.SONG_MODEL) || SONG_MODEL;
  const userText = [
    "Title:", title || "(none yet)", "",
    "The sound:", style || "(not described)", "",
    "Draft or notes:", draft || "(none)"
  ].concat(songAboutLines(payload), songVoiceLines(cleanSongExamples(payload.examples))).join("\n");

  if (await overDailyLimit(env, "claude", claudeWeight(model))) return dailyLimitResponse("claude", request, env);

  let response;
  try {
    response = await callAnthropic(env, {
      model: model,
      max_tokens: MAX_LAB_TOKENS,
      system: LYRICS_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userText }],
      output_config: Object.assign({ format: { type: "json_schema", schema: LYRICS_SCHEMA } }, effortFor(model, SONG_EFFORT))
    });
  } catch (err) {
    return jsonResponse({ error: "Could not reach Anthropic." }, 502, request, env);
  }
  const rawText = await response.text();
  const parsed = safeJsonParse(rawText);
  if (!response.ok) {
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = anthropicReason(response.status, apiError, rawText);
    return jsonResponse(
      { error: "Anthropic API request failed (" + response.status + "): " + reason },
      response.status === 429 ? 429 : 502,
      request,
      env
    );
  }
  await recordClaudeUsage(env, "lyrics", model, parsed);
  const declined = refusalMessage(parsed);
  if (declined) return jsonResponse({ error: declined }, 502, request, env);
  let song;
  try {
    song = extractJsonObject(extractAnthropicText(parsed || {}));
  } catch (err) {
    song = null;
  }
  const lyrics = cleanString(song && song.lyrics);
  if (!lyrics) {
    return jsonResponse({ error: "Claude returned no lyrics. Try again." }, 502, request, env);
  }
  return jsonResponse({ title: title || cleanString(song.title).slice(0, MAX_SONG_TITLE), lyrics: lyrics }, 200, request, env);
}

// A painting of the title as a scene, coloured by the music. Asked for an
// "album cover" with the title named, FLUX lettered it across the picture
// (misspelt) despite "no text"; as "a scene of harbour lights" in a
// painting it draws the scene. Measured 2026-10-04.
function buildCoverPrompt(title, style) {
  return [
    "A square painting with no text in it" + (title ? ": a scene of " + title.toLowerCase() : "") + ".",
    style ? "Its mood and colours come from this music: " + style.slice(0, 600) + "." : "",
    "Cinematic light, rich colour, a strong simple composition.",
    "No text, no letters, no words, no signs, no typography, no logos, no watermark anywhere in the image."
  ].filter(Boolean).join(" ");
}

async function handleCover(request, env) {
  if (!env.AI) {
    return jsonResponse({ error: "Workers AI binding \"AI\" is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const title = cleanString(payload.title).slice(0, MAX_SONG_TITLE);
  const style = cleanString(payload.style).slice(0, MAX_SONG_STYLE);
  if (!title && !style) {
    return jsonResponse({ error: "Give a title or a description of the sound." }, 400, request, env);
  }
  let result;
  try {
    result = await env.AI.run(IMAGE_MODEL, { prompt: buildCoverPrompt(title, style), steps: COVER_STEPS });
  } catch (err) {
    return jsonResponse({ error: "Cover generation failed.", details: cleanString(err && err.message) }, 502, request, env);
  }
  await recordUsage(env, "cover", IMAGE_MODEL, { units: 1, neurons: aiNeurons(result) });
  const image = cleanString(result && result.image);
  if (!image) {
    return jsonResponse({ error: "Cover generation returned no image." }, 502, request, env);
  }
  return jsonResponse({ model: IMAGE_MODEL, mime: "image/jpeg", image: image }, 200, request, env);
}

// A release cover's picture: one idea -- the look, the scene, its colours --
// and quiet space where the app sets the words (the foot, the head, or
// nowhere). Nothing of a house style is added: "rich colour and cinematic
// light" and the raw Suno style used to go on every request, and every cover
// came out as the same golden oil painting (2026-12-25). No lettering in the
// picture: the app sets the title and artist, so they are spelt as released.
const COVER_SPACES = {
  bottom: "The lower two fifths are quiet and low in detail, even in tone, with nothing important in them; the subject sits above.",
  top: "The upper two fifths are quiet and low in detail, even in tone, with nothing important in them; the subject sits below."
};
function buildReleaseCoverPrompt(input) {
  const look = RELEASE_COVER_LOOKS[input.look] || RELEASE_COVER_LOOKS.painting;
  const scene = (input.scene || "a scene of " + input.title.toLowerCase()).replace(/[.\s]+$/, "");
  return [
    look + ", full bleed: " + scene + ".",
    input.colours ? "Colours: " + input.colours.replace(/[.\s]+$/, "") + "." : "",
    !input.colours && input.mood ? "The mood is " + input.mood.toLowerCase() + "." : "",
    COVER_SPACES[input.space] || "",
    "The scene runs off all four edges. No lettering, signs or logos."
  ].filter(Boolean).join(" ");
}

function imageMime(base64) {
  if (/^iVBOR/.test(base64)) return "image/png";
  if (/^UklGR/.test(base64)) return "image/webp";
  return "image/jpeg";
}

// POST /release-cover { title, scene, colours, mood, look, space, fine, seed }
// -> { model, mime, image (base64), size, seed }, counted against
// COVER_DAILY_LIMIT. FLUX.2 takes its input as multipart form data, even a
// prompt alone; passing the form through a Response makes the body and its
// boundary.
async function handleReleaseCover(request, env) {
  if (!env.AI) {
    return jsonResponse({ error: "Workers AI binding \"AI\" is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const input = {
    title: cleanString(payload.title).slice(0, MAX_SONG_TITLE),
    scene: cleanString(payload.scene).slice(0, MAX_COVER_SCENE),
    colours: cleanString(payload.colours).slice(0, MAX_COVER_COLOURS),
    mood: cleanString(payload.mood).slice(0, 80),
    look: cleanString(payload.look),
    // An app from before covers knew where their words go sets them low.
    space: payload.space === undefined ? "bottom" : cleanString(payload.space)
  };
  if (!input.title && !input.scene) {
    return jsonResponse({ error: "Give a title or say what the picture should show." }, 400, request, env);
  }
  const seed = Number.isInteger(payload.seed) && payload.seed >= 0 && payload.seed < 2147483648
    ? payload.seed : Math.floor(Math.random() * 2147483647);
  if (await overDailyLimit(env, "cover", 1)) return dailyLimitResponse("cover", request, env);
  const form = new FormData();
  form.append("prompt", buildReleaseCoverPrompt(input));
  form.append("width", String(RELEASE_COVER_SIZE));
  form.append("height", String(RELEASE_COVER_SIZE));
  form.append("seed", String(seed));
  const multipart = new Response(form);
  const model = payload.fine === true ? RELEASE_COVER_FINE_MODEL : RELEASE_COVER_MODEL;
  let result;
  try {
    result = await env.AI.run(model, {
      multipart: { body: multipart.body, contentType: multipart.headers.get("content-type") }
    });
  } catch (err) {
    const reason = cleanString(err && err.message);
    // The free plan's 10,000 neurons a day, shared with lyric timing,
    // search and the Create page's covers.
    if (/\b4006\b|daily free allocation/i.test(reason)) {
      return jsonResponse({ error: "Cloudflare's free AI allowance for today is used up. It starts again at 8am Philippine time (midnight UTC).", dailyLimit: true, details: reason }, 429, request, env);
    }
    return jsonResponse({ error: "The cover picture couldn't be made.", details: reason }, 502, request, env);
  }
  const image = cleanString(result && result.image);
  if (!image) {
    return jsonResponse({ error: "The cover picture came back empty." }, 502, request, env);
  }
  await recordUsage(env, "release-cover", model, { units: 1, neurons: aiNeurons(result) });
  return jsonResponse({ model: model, mime: imageMime(image), image: image, size: RELEASE_COVER_SIZE, seed: seed }, 200, request, env);
}

// POST /cover-scene { title, lyrics, sound, about } -> { ideas: [{ kind,
// look, scene, colours, space }], lettering, scene }
// Four different pictures for a release cover, written by Claude from the
// song's own lyrics and the songwriter's About me, to choose between, and
// the lettering that suits the song. The app's first try was the title and
// the song's themes ("A scene of you were the weather, about overlooked
// love") -- an idea, not a picture -- and FLUX painted a vague blur the user
// called generic (2026-10-12). One scene a song then drew the title: Fresh
// Cup, Clean Slate was a cup, twice (2026-12-25). So there are four, of
// different kinds, each with its own look, colours and place for the words.
// `scene` is the first idea's, for an app that knows only the one.
const MAX_SCENE_LYRICS = 4000;
const MAX_COVER_SCENE = 600;
const MAX_COVER_COLOURS = 160;
const COVER_KINDS = ["closeup", "place", "figure", "abstract"];
const COVER_LETTERING = ["wide", "serif", "poster", "quiet", "hand"];
const COVER_SCENE_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: COVER_KINDS },
          look: { type: "string", enum: Object.keys(RELEASE_COVER_LOOKS) },
          scene: { type: "string" },
          colours: { type: "string" },
          space: { type: "string", enum: ["bottom", "top"] }
        },
        required: ["kind", "look", "scene", "colours", "space"],
        additionalProperties: false
      }
    },
    lettering: { type: "string", enum: COVER_LETTERING }
  },
  required: ["ideas", "lettering"],
  additionalProperties: false
};
const COVER_SCENE_PROMPT = [
  "You art-direct square music release covers for Spotify. You get a song's title, its lyrics, what it sounds like, and About me: the songwriter's life in their own words. Give four different ideas for this song's cover, each described for an image model to paint, so the songwriter can choose between them.",
  "Find the song's central feeling first; every idea has to carry it. The four, one of each kind, in this order: closeup -- one object or detail from the lyrics, seen large and near; place -- somewhere the song is set or points to, with nobody in it; figure -- one person, small or turned away, whose posture or position says what the song says; abstract -- the feeling as shape, colour and texture alone, with nothing recognisable in it.",
  "The four must not look like one another: change the subject, the framing, the light, the colours and the look. If the title names an object, only one idea may show that object. Prefer the line in the lyrics nobody else would have written over the first picture the title brings to mind.",
  "Describe things, places and light, not ideas: an image model can paint rain on a window on a Sunday morning, not overlooked love. For the abstract, describe the actual shapes, their edges, sizes and where they sit.",
  "Design for a 64 x 64 pixel thumbnail: one dominant subject with a clear silhouette, filling a good part of the picture, set apart from a simple background by light or colour. At most two supporting details, only when they help tell this song's story. No busy streets, crowds or collections of objects. A figure is small beside its setting, yet still at least a quarter of the picture's height, dark on light or light on dark.",
  "space says which end of the picture, the lower or upper two fifths, is left quiet for the title, set there later by the app: bottom or top. Choose what suits the composition, and use top at least once. Put the subject clear of it, and say in the scene where the subject sits. The quiet space is part of the scene -- sky, wall, water, table, shadow -- not a blank panel.",
  "look is one of: painting (oil, visible brushwork), watercolour (loose, pale washes), photo (natural light), film (grainy 35mm), illustration (flat, a few bold shapes), print (screen print in two or three inks), abstract. Choose what suits the song and that idea; use at least three different looks across the four.",
  "colours names two to four colours and which one leads, such as 'deep teal, with one warm ochre light'. Choose colours and light that match the lyrics' emotional direction, the sound as supporting context: openness and early light for a hopeful fresh start, no gloom just because the music is quiet, no forced sunshine for grief or doubt. Keep the weather and time of day the lyrics state. Golden hour and sunset are the default of every image model: use them only when the lyrics do.",
  "Never turn the artist's name, a surname or a translated name into visual wordplay or a mascot. Include an object only when the lyrics call for it. About me is context, not a source of props: no laptop, coffee, local vehicles or landmarks unless the song names them. Don't invent private details.",
  "No text, letters, signs, screens, labels or logos in any picture; leave out things that carry them, such as shopfronts, buses and number plates. No faces.",
  "lettering is the title's type, chosen for the whole song: wide (broad modern sans, confident), serif (warm, literary, for folk and ballads), poster (tall heavy capitals, for bold hooks and upbeat songs), quiet (small, spaced, lots of air, for intimate or ambient songs), hand (handwritten, for letters, home recordings and lullabies).",
  "Each scene is two concise sentences in English, under 420 characters: the subject, where it sits in the square and how near, the setting, the light. No song summary, no typography, no reasoning. The reply is JSON: { \"ideas\": [{ \"kind\", \"look\", \"scene\", \"colours\", \"space\" }, ...four], \"lettering\": \"...\" }."
].join("\n");

async function handleCoverScene(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const title = cleanString(payload.title).slice(0, MAX_SONG_TITLE);
  const lyrics = cleanString(payload.lyrics).slice(0, MAX_SCENE_LYRICS);
  if (!lyrics) {
    return jsonResponse({ error: "Ideas are written from the lyrics, and this song has none." }, 400, request, env);
  }
  const lines = [
    "Title: " + (title || "(none)"),
    "Sound: " + (cleanString(payload.sound).slice(0, 500) || "(not described)"),
    "",
    "About me:",
    cleanString(payload.about).slice(0, MAX_ABOUT) || "(not written yet)",
    "",
    "Lyrics:",
    lyrics
  ];
  const asked = await askSongLabClaude(request, env, payload, "cover-scene", COVER_SCENE_PROMPT, lines, COVER_SCENE_SCHEMA, "medium");
  if (asked.response) return asked.response;
  const answer = asked.answer || {};
  const ideas = (Array.isArray(answer.ideas) ? answer.ideas : []).map(function (idea) {
    const look = cleanString(idea && idea.look);
    const kind = cleanString(idea && idea.kind);
    return {
      kind: COVER_KINDS.includes(kind) ? kind : "place",
      look: RELEASE_COVER_LOOKS[look] ? look : "painting",
      scene: cleanString(idea && idea.scene).slice(0, MAX_COVER_SCENE),
      colours: cleanString(idea && idea.colours).slice(0, MAX_COVER_COLOURS),
      space: idea && idea.space === "top" ? "top" : "bottom"
    };
  }).filter(function (idea) { return idea.scene; }).slice(0, COVER_KINDS.length);
  if (!ideas.length) {
    return jsonResponse({ error: "Claude returned no ideas. Try again." }, 502, request, env);
  }
  const lettering = cleanString(answer.lettering);
  return jsonResponse({
    ideas: ideas,
    lettering: COVER_LETTERING.includes(lettering) ? lettering : "wide",
    scene: ideas[0].scene
  }, 200, request, env);
}

// ─── Search by meaning ───────────────────────────────────────────────────────

// POST /embed { texts: [...] } -> { model, vectors: [[...1024 numbers], ...] }
// BGE-M3 on Workers AI: multilingual (the vault holds Bikol and Tagalog
// songs as well as English), one vector per text. The app sends a song's
// words a few at a time, and a search query on its own; batches stay small
// so turning the answer into JSON never costs the worker much CPU.
// ── Translate and explain ────────────────────────────────────────────────
// POST /translate { title, lyrics, lines: [sung lines], language, model? }
// -> { from, same, lines: [one per sung line], about, notes: [{ line, note }] }
// One translated line per sung line, so the app can show each under its
// original and keep it timed to the music.

const MAX_TRANSLATE_LINES = 200;
const MAX_TRANSLATE_LINE = 300;
const MAX_TRANSLATE_TOKENS = 4096;
// Translation is where a stronger model earns its cost (about 2 cents a song,
// once): the fast one took Bikol for Hiligaynon and mistranslated it.
const TRANSLATE_MODEL = "claude-sonnet-5-5";
const TRANSLATE_SYSTEM_PROMPT = [
  "You translate song lyrics and explain them, for the songwriter and the friends they share songs with.",
  "You get a song's title, its whole lyric sheet for context, its sung lines numbered, and a target language.",
  "The songwriter writes in English, Tagalog and Bikol (Central Bikol, from the Bicol region of the Philippines). Don't mistake Bikol for Hiligaynon, Cebuano or Waray.",
  "Translate each numbered line into the target language as a natural line that keeps its meaning and feeling, not word for word. Keep names as they are. A line already in the target language, or an ad-lib like \"oh\", stays as it is.",
  "Then, writing in the target language, say what the song is about and how it feels in two to four plain sentences, and add up to six short notes on lines where an idiom, slang, a cultural or local reference, or wordplay needs explaining. Leave notes empty when nothing does.",
  "Reply with JSON only, no prose around it:",
  "{\"from\": \"the language the song is mostly in, named in English, e.g. Bikol, Tagalog, English\", \"same\": true only if every line is already in the target language, \"lines\": [one string per numbered line, in order, exactly as many as there are numbered lines; [] when same is true], \"about\": \"...\", \"notes\": [{\"line\": the line number, \"note\": \"...\"}]}"
].join("\n");

async function handleTranslate(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const language = cleanString(payload.language).slice(0, 40);
  const lines = Array.isArray(payload.lines) ? payload.lines.map(function (line) { return cleanString(line).slice(0, MAX_TRANSLATE_LINE); }) : [];
  if (!language || !lines.length) {
    return jsonResponse({ error: "Send the sung lines and a language to translate into." }, 400, request, env);
  }
  if (lines.length > MAX_TRANSLATE_LINES) {
    return jsonResponse({ error: "This song has more lines than can be translated at once." }, 400, request, env);
  }
  const title = cleanString(payload.title).slice(0, MAX_SONG_TITLE);
  const sheet = cleanString(payload.lyrics).slice(0, MAX_SONG_LYRICS);
  const model = cleanString(payload.model) || cleanString(env.TRANSLATE_MODEL) || TRANSLATE_MODEL;
  const userText = [
    "Target language: " + language, "",
    "Title: " + (title || "(untitled)"), "",
    "Lyric sheet:", sheet || lines.join("\n"), "",
    "Sung lines (" + lines.length + "):",
    lines.map(function (line, i) { return (i + 1) + ". " + line; }).join("\n")
  ].join("\n");

  if (await overDailyLimit(env, "claude", claudeWeight(model))) return dailyLimitResponse("claude", request, env);

  let response;
  try {
    response = await callAnthropic(env, {
      model: model,
      max_tokens: MAX_TRANSLATE_TOKENS,
      // No temperature and no started reply: newer models refuse both.
      system: TRANSLATE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userText }]
    });
  } catch (err) {
    return jsonResponse({ error: "Could not reach Anthropic." }, 502, request, env);
  }
  const rawText = await response.text();
  const parsed = safeJsonParse(rawText);
  if (!response.ok) {
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = anthropicReason(response.status, apiError, rawText);
    return jsonResponse(
      { error: "Anthropic API request failed (" + response.status + "): " + reason },
      response.status === 429 ? 429 : 502,
      request,
      env
    );
  }
  await recordClaudeUsage(env, "translate", model, parsed);
  let answer;
  try {
    answer = extractJsonObject(extractAnthropicText(parsed || {}));
  } catch (err) {
    answer = null;
  }
  if (!answer) {
    return jsonResponse({ error: "Claude's translation came back unreadable. Try again." }, 502, request, env);
  }
  const same = answer.same === true;
  let translated = Array.isArray(answer.lines) ? answer.lines.map(function (line) { return cleanString(line).slice(0, MAX_TRANSLATE_LINE * 2); }) : [];
  if (!same) {
    // A line or two out is padded or trimmed; more than that means the lines
    // no longer line up, and a wrong line under each lyric is worse than none.
    if (Math.abs(translated.length - lines.length) > 2) {
      return jsonResponse({ error: "Claude's translation didn't line up with the song. Try again." }, 502, request, env);
    }
    translated = lines.map(function (_, i) { return translated[i] || ""; });
  }
  const notes = (Array.isArray(answer.notes) ? answer.notes : [])
    .map(function (item) {
      return { line: Math.round(Number(item && item.line)), note: cleanString(item && item.note).slice(0, 400) };
    })
    .filter(function (item) { return item.note && item.line >= 1 && item.line <= lines.length; })
    .slice(0, 6);
  return jsonResponse({
    from: cleanString(answer.from).slice(0, 40),
    same: same,
    lines: same ? [] : translated,
    about: cleanString(answer.about).slice(0, 1200),
    notes: notes
  }, 200, request, env);
}

// ── The story behind a song ──────────────────────────────────────────────
// POST /story { title, prompt, lyrics, summary, notes } -> { story }
// A short liner note in the songwriter's voice, drafted from their own notes
// and the song, for them to edit. Written by the translation model, which
// writes better than the metadata one; nothing is invented.

const MAX_STORY_NOTES = 1500;
const STORY_SYSTEM_PROMPT = [
  "You help a songwriter write the short note that goes with a song, like liner notes: the story behind it.",
  "Write it in the first person, as the songwriter, in plain and warm words: two to four sentences, under 90 words.",
  "Use only what you are given. The songwriter's own notes come first; the lyrics, the description and the prompt they gave the music AI show what the song is about and how it feels. Never invent people, places, dates or events that aren't there. If the notes don't say who it's for or when it was written, write about the feeling and what the song says instead.",
  "Write in the language of the songwriter's notes, or English when there are none.",
  "No title, no quotation marks around it, no hashtags, no emoji. Reply with the note only."
].join("\n");

async function handleSongStory(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const title = cleanString(payload.title).slice(0, MAX_SONG_TITLE);
  const lyrics = cleanString(payload.lyrics).slice(0, MAX_SONG_LYRICS);
  const notes = cleanString(payload.notes).slice(0, MAX_STORY_NOTES);
  const summary = cleanString(payload.summary).slice(0, 600);
  const prompt = cleanString(payload.prompt).slice(0, MAX_SONG_STYLE);
  if (!notes && !lyrics && !summary && !prompt) {
    return jsonResponse({ error: "Write a few notes, or add lyrics, to draft from." }, 400, request, env);
  }
  const userText = [
    "Title: " + (title || "(untitled)"), "",
    "My notes:", notes || "(none)", "",
    "What the song is about:", summary || "(not described)", "",
    "The prompt I gave the music AI:", prompt || "(none)", "",
    "Lyrics:", lyrics || "(instrumental)"
  ].join("\n");

  const model = cleanString(payload.model) || cleanString(env.TRANSLATE_MODEL) || TRANSLATE_MODEL;
  if (await overDailyLimit(env, "claude", claudeWeight(model))) return dailyLimitResponse("claude", request, env);

  let response;
  try {
    response = await callAnthropic(env, {
      model: model,
      max_tokens: 400,
      system: STORY_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userText }]
    });
  } catch (err) {
    return jsonResponse({ error: "Could not reach Anthropic." }, 502, request, env);
  }
  const rawText = await response.text();
  const parsed = safeJsonParse(rawText);
  if (!response.ok) {
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = anthropicReason(response.status, apiError, rawText);
    return jsonResponse(
      { error: "Anthropic API request failed (" + response.status + "): " + reason },
      response.status === 429 ? 429 : 502,
      request,
      env
    );
  }
  await recordClaudeUsage(env, "story", model, parsed);
  const story = cleanString(extractAnthropicText(parsed || {})).replace(/^["\u201c]+|["\u201d]+$/g, "").trim().slice(0, 1200);
  if (!story) {
    return jsonResponse({ error: "Claude returned nothing. Try again." }, 502, request, env);
  }
  return jsonResponse({ story: story }, 200, request, env);
}

// ── Song lab ─────────────────────────────────────────────────────────────
// POST /songlab { what, who, feel, language, examples: [{ title, made, sound, lyrics }],
//                 previous: { title, style, lyrics }, change, model? }
// -> { title, style, lyrics, about }
// The songwriter's next song, ready to paste into Suno: a style for its
// Style of Music box and a lyric sheet, in the voice of their own newest
// songs (the examples, picked by the app -- js/data/song-lab.js), written
// from their answers to three questions -- what the song is about (a story,
// a thought or a brief like "a Christmas song"), who it is for, how it
// should feel -- and from About me (about, their life in their own words,
// with today's date). Nothing is written without the first answer. With a
// previous draft and a change, that draft rewritten. Written by the writing
// model, like translations and stories.
//
// POST /songlab/ideas { about, today, examples, recent: ["title: what it was about"] }
// -> { ideas: [{ what, who, feel }] }
// Three answers to start from, for when nothing comes to mind: drawn from
// About me, the time of year and what their songs keep coming back to.

const MAX_LAB_WHAT = 1000;
const MAX_LAB_SHORT = 160;
const MAX_LAB_CHANGE = 500;
const MAX_LAB_TOKENS = 8192;
const MAX_LAB_IDEAS = 3;
const LAB_LANGUAGES = ["Like my songs", "English", "Tagalog", "Bikol", "Taglish"];
const SONGLAB_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    style: { type: "string" },
    lyrics: { type: "string" },
    about: { type: "string" }
  },
  required: ["title", "style", "lyrics", "about"],
  additionalProperties: false
};
const SONGLAB_SYSTEM_PROMPT = SONG_VOICE_PROMPT + "\n" + [
  "They tell you what the song is about -- something that happened, something on their mind, or the kind of song they want -- and maybe who it is for and how it should feel. That leads; About me fills in their life.",
  "The reply is JSON:",
  "- title: short, in the song's language: the song's central line, or the heart of it.",
  "- style: for Suno's Style of Music box: genre, mood, instruments, voice, tempo and production as comma-separated descriptors, under 300 characters, close to the sound of their newest songs, with a tempo and energy that suit this feeling. When the lyrics have Tagalog or Bikol lines, the style names the languages sung and a native Filipino singer (\"Tagalog and English vocals, native Filipino singer\"), so Suno says them the way a speaker would. Never name a real artist, band or song; Suno refuses them.",
  "- lyrics: the sheet for Suno's lyrics box. Each section tag alone on its own line in square brackets, the way their songs tag them; a production cue goes inside the tag after a dash, as they write it ([Bridge - mandolin only, then bass enters]). Suno sings every line that isn't in square brackets, so no stage directions or sound descriptions in the lyrics, in parentheses or otherwise; parentheses only for sung backing vocals. About three minutes, under 2,500 characters.",
  "- about: one plain sentence in English: what the song says.",
  "Given a previous draft and a change, rewrite the draft with that change and keep what works."
].join("\n");

const SONG_IDEAS_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: { what: { type: "string" }, who: { type: "string" }, feel: { type: "string" } },
        required: ["what", "who", "feel"],
        additionalProperties: false
      }
    }
  },
  required: ["ideas"],
  additionalProperties: false
};
const SONG_IDEAS_PROMPT = [
  "You help one songwriter find what to write their next song about. They make songs in Suno and keep them in SonicVault.",
  "You get today's date, About me (them, in their own words), some of their own songs (the newest, then the ones they play most), and the songs drafted for them lately.",
  "Offer three things they could write about next, each from a different part of their life as About me tells it -- what is going on now, the people in it, the time of year -- and what their songs keep coming back to. Not what one of their songs or a recent draft already says.",
  "Use only what About me and their songs say about their life: no names, places, relatives, jobs or events beyond those, and no he or she for them. Where About me says little, point at a moment or a feeling they will recognise and let them add the true details.",
  "Each idea, in plain English:",
  "- what: a short phrase naming the song's subject, the way a songwriter jots down a song idea. Never claim something happened that About me doesn't say, and no lead-in like \"You could write about\".",
  "- who: who the song would be sung to, in a few words, or \"yourself\".",
  "- feel: two or three words for how it should feel.",
  "The reply is JSON: { \"ideas\": [ { \"what\": \"...\", \"who\": \"...\", \"feel\": \"...\" } ] }, with three ideas."
].join("\n");

// The three answers, as lines of the request.
function songLabStoryLines(what, who, feel) {
  return [
    "What the song is about: " + what,
    "Who it's for: " + (who || "(not said)"),
    "How it should feel: " + (feel || "(not said)")
  ];
}

async function handleSongLab(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  // An app still on an older token sends its one box as idea.
  const what = cleanString(payload.what || payload.idea).slice(0, MAX_LAB_WHAT);
  const who = cleanString(payload.who).slice(0, MAX_LAB_SHORT);
  const feel = cleanString(payload.feel).slice(0, MAX_LAB_SHORT);
  const language = LAB_LANGUAGES.includes(cleanString(payload.language)) ? cleanString(payload.language) : LAB_LANGUAGES[0];
  const examples = cleanSongExamples(payload.examples);
  const previous = payload.previous && typeof payload.previous === "object" ? {
    title: cleanString(payload.previous.title).slice(0, MAX_SONG_TITLE),
    style: cleanString(payload.previous.style).slice(0, MAX_SONG_STYLE),
    lyrics: cleanString(payload.previous.lyrics).slice(0, MAX_SONG_LYRICS)
  } : null;
  const change = cleanString(payload.change).slice(0, MAX_LAB_CHANGE);
  if (change && !(previous && previous.lyrics)) {
    return jsonResponse({ error: "Send the draft to change along with the change." }, 400, request, env);
  }
  if (!what && !change) {
    return jsonResponse({ error: "Say what the song is about first." }, 400, request, env);
  }

  const lines = ["Language: " + language].concat(what ? songLabStoryLines(what, who, feel) : [], songAboutLines(payload), songVoiceLines(examples));
  if (change) {
    lines.push("", "Previous draft:", "Title: " + previous.title, "Style: " + previous.style, "Lyrics:", previous.lyrics, "", "Change: " + change);
  }

  const asked = await askSongLabClaude(request, env, payload, "song-lab", SONGLAB_SYSTEM_PROMPT, lines, SONGLAB_SCHEMA, SONG_EFFORT, true);
  if (asked.response) return asked.response;
  const song = asked.answer;
  const lyrics = cleanString(song && song.lyrics).slice(0, MAX_SONG_LYRICS);
  if (!lyrics) {
    return jsonResponse({ error: "Claude returned no lyrics. Try again." }, 502, request, env);
  }
  return jsonResponse({
    title: cleanString(song.title).slice(0, MAX_SONG_TITLE),
    style: cleanString(song.style).slice(0, MAX_SONG_STYLE),
    lyrics: lyrics,
    about: cleanString(song.about).slice(0, 600)
  }, 200, request, env);
}

async function handleSongIdeas(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const examples = cleanSongExamples(payload.examples);
  if (!examples.length) {
    return jsonResponse({ error: "Ideas come from your songs: the vault needs a few with lyrics first." }, 400, request, env);
  }
  const lines = songAboutLines(payload).concat(songVoiceLines(examples));
  const recent = (Array.isArray(payload.recent) ? payload.recent : []).map(function (item) { return cleanString(item).slice(0, 360); }).filter(Boolean).slice(0, MAX_RECENT_DRAFTS);
  if (recent.length) {
    lines.push("", "Drafted for them lately:");
    recent.forEach(function (item) { lines.push("- " + item); });
  }

  // Three short answers need less thought than a song.
  const asked = await askSongLabClaude(request, env, payload, "song-ideas", SONG_IDEAS_PROMPT, lines, SONG_IDEAS_SCHEMA, "medium");
  if (asked.response) return asked.response;
  const ideas = (asked.answer && Array.isArray(asked.answer.ideas) ? asked.answer.ideas : []).map(function (idea) {
    return {
      what: cleanString(idea && idea.what).slice(0, MAX_LAB_WHAT),
      who: cleanString(idea && idea.who).slice(0, MAX_LAB_SHORT),
      feel: cleanString(idea && idea.feel).slice(0, MAX_LAB_SHORT)
    };
  }).filter(function (idea) { return idea.what; }).slice(0, MAX_LAB_IDEAS);
  if (!ideas.length) {
    return jsonResponse({ error: "Claude returned no ideas. Try again." }, 502, request, env);
  }
  return jsonResponse({ ideas: ideas }, 200, request, env);
}

// One call for a piece of writing -- a song, ideas, a cover's scene --
// answered as JSON: { answer } with the parsed JSON, or { response }
// carrying the error to send back. Songs go to the song model (Opus), the
// rest to the writing model (Sonnet).
async function askSongLabClaude(request, env, payload, feature, system, lines, schema, effort, songwriting) {
  const model = cleanString(payload.model) || (songwriting ? cleanString(env.SONG_MODEL) || SONG_MODEL : cleanString(env.TRANSLATE_MODEL) || TRANSLATE_MODEL);
  if (await overDailyLimit(env, "claude", claudeWeight(model))) return { response: dailyLimitResponse("claude", request, env) };

  let response;
  try {
    response = await callAnthropic(env, {
      model: model,
      max_tokens: MAX_LAB_TOKENS,
      system: system,
      messages: [{ role: "user", content: lines.join("\n") }],
      output_config: Object.assign({ format: { type: "json_schema", schema: schema } }, effortFor(model, effort))
    });
  } catch (err) {
    return { response: jsonResponse({ error: "Could not reach Anthropic." }, 502, request, env) };
  }
  const rawText = await response.text();
  const parsed = safeJsonParse(rawText);
  if (!response.ok) {
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = anthropicReason(response.status, apiError, rawText);
    return { response: jsonResponse(
      { error: "Anthropic API request failed (" + response.status + "): " + reason },
      response.status === 429 ? 429 : 502,
      request,
      env
    ) };
  }
  await recordClaudeUsage(env, feature, model, parsed);
  const declined = refusalMessage(parsed);
  if (declined) return { response: jsonResponse({ error: declined }, 502, request, env) };
  try {
    return { answer: extractJsonObject(extractAnthropicText(parsed || {})) };
  } catch (err) {
    return { answer: null };
  }
}

// ── Ask your vault ───────────────────────────────────────────────────────
// POST /ask { question, catalog, passages, history: [{ q, a, songs, action }], today }
// -> { answer, songs: [ids], action: "none" | "play" | "queue" | "playlist", playlistName }
// The app writes the whole vault out as a catalog (js/data/ask.js): a line
// per song, with the totals already counted at the top. With the question
// come the lyrics of the songs closest to it in meaning. The catalog sits in
// the system prompt behind a cache breakpoint, so a follow-up within five
// minutes reads it from the cache at a tenth of the price.

const MAX_ASK_QUESTION = 500;
const MAX_ASK_CATALOG = 600000;
const MAX_ASK_PASSAGES = 40000;
const MAX_ASK_HISTORY = 6;
const MAX_ASK_SONGS = 30;
const ASK_ACTIONS = ["none", "play", "queue", "playlist"];
const ASK_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    songs: { type: "array", items: { type: "string" } },
    action: { type: "string", enum: ASK_ACTIONS },
    playlistName: { type: "string" }
  },
  required: ["answer", "songs", "action", "playlistName"],
  additionalProperties: false
};
const ASK_SYSTEM_PROMPT = [
  "You are the assistant in SonicVault, one songwriter's private vault of their own songs, most made with Suno, in English, Tagalog and Bikol.",
  "Answer their questions about their songs, and pick songs for them to play, from the vault below: one line per song, its id in [brackets], with the totals counted at the top. The lyrics of the songs closest to a question come with it.",
  "Use only what the vault says. Never invent a song, a number, a line or a fact; when the vault can't answer, say so. Where a total at the top answers a question, use it rather than counting lines.",
  "Talk to them as \"you\", warmly and briefly: a sentence or three, or a short list. Name songs by their titles.",
  "The reply is JSON:",
  "- answer: what you say.",
  "- songs: the ids of the songs the answer is about, or that fit what they asked for, best first, at most 30, exactly as written in the vault. Empty when no particular songs apply.",
  "- action: \"play\" when they ask to play, hear or put on something; \"queue\" when they ask to add songs to what is playing or up next; \"playlist\" when they ask for a playlist to be made or saved; otherwise \"none\".",
  "- playlistName: a short name for the playlist when action is \"playlist\", otherwise empty.",
  "The app starts playing or queues the songs as soon as you answer. A playlist is only saved when they tap Save, so offer it (\"here's a playlist you can save\") rather than saying it is saved.",
  "For a length of time (\"30 minutes of...\"), choose songs whose lengths add up to about that."
].join("\n");

function askIds(list) {
  return Array.isArray(list) ? list.map(cleanString).filter(Boolean).slice(0, 40) : [];
}

async function handleAsk(request, env) {
  if (!env.ANTHROPIC_API_KEY) {
    return jsonResponse({ error: "Worker secret ANTHROPIC_API_KEY is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400, request, env);
  }
  const question = cleanString(payload.question).slice(0, MAX_ASK_QUESTION);
  const catalog = cleanString(payload.catalog);
  if (!question || !catalog) {
    return jsonResponse({ error: "Ask a question about a vault with songs in it." }, 400, request, env);
  }
  if (catalog.length > MAX_ASK_CATALOG) {
    return jsonResponse({ error: "The vault is too big to send with a question." }, 413, request, env);
  }
  const passages = cleanString(payload.passages).slice(0, MAX_ASK_PASSAGES);
  const today = /^\d{4}-\d{2}-\d{2}$/.test(cleanString(payload.today)) ? cleanString(payload.today) : new Date().toISOString().slice(0, 10);

  // Earlier turns go back as they were answered, so a follow-up ("only the
  // Bikol ones") has something to follow.
  const messages = [];
  (Array.isArray(payload.history) ? payload.history : []).slice(-MAX_ASK_HISTORY).forEach(function (turn) {
    const q = cleanString(turn && turn.q).slice(0, MAX_ASK_QUESTION);
    const a = cleanString(turn && turn.a).slice(0, 2000);
    if (!q || !a) return;
    messages.push({ role: "user", content: "Question: " + q });
    messages.push({ role: "assistant", content: JSON.stringify({
      answer: a,
      songs: askIds(turn.songs),
      action: ASK_ACTIONS.includes(turn.action) ? turn.action : "none",
      playlistName: ""
    }) });
  });
  messages.push({ role: "user", content: "Question: " + question + (passages ? "\n\nLyrics of the songs closest to this question:\n\n" + passages : "") });

  const model = cleanString(payload.model) || MODEL_NAME;
  if (await overDailyLimit(env, "claude", claudeWeight(model))) return dailyLimitResponse("claude", request, env);

  let response;
  try {
    response = await callAnthropic(env, {
      model: model,
      max_tokens: MAX_TOKENS,
      system: [
        { type: "text", text: ASK_SYSTEM_PROMPT + "\nToday is " + today + "." },
        { type: "text", text: "The vault:\n" + catalog, cache_control: { type: "ephemeral" } }
      ],
      messages: messages,
      output_config: Object.assign({ format: { type: "json_schema", schema: ASK_SCHEMA } }, effortFor(model, "low"))
    });
  } catch (err) {
    return jsonResponse({ error: "Could not reach Anthropic." }, 502, request, env);
  }
  const rawText = await response.text();
  const parsed = safeJsonParse(rawText);
  if (!response.ok) {
    const apiError = parsed && parsed.error ? parsed.error : {};
    const reason = anthropicReason(response.status, apiError, rawText);
    return jsonResponse(
      { error: "Anthropic API request failed (" + response.status + "): " + reason },
      response.status === 429 ? 429 : 502,
      request,
      env
    );
  }
  await recordClaudeUsage(env, "ask", model, parsed);
  const declined = refusalMessage(parsed);
  if (declined) return jsonResponse({ error: declined }, 502, request, env);
  let reply;
  try {
    reply = extractJsonObject(extractAnthropicText(parsed || {}));
  } catch (err) {
    reply = null;
  }
  const answer = cleanString(reply && reply.answer).slice(0, 3000);
  if (!answer) {
    return jsonResponse({ error: "Claude's answer came back unreadable. Try again." }, 502, request, env);
  }
  // Only songs that are in the vault: an id Claude made up goes no further.
  const songs = askIds(reply.songs).filter(function (id, i, all) {
    return all.indexOf(id) === i && catalog.includes("[" + id + "]");
  }).slice(0, MAX_ASK_SONGS);
  const action = ASK_ACTIONS.includes(reply.action) ? reply.action : "none";
  return jsonResponse({
    answer: answer,
    songs: songs,
    action: songs.length ? action : "none",
    playlistName: action === "playlist" ? cleanString(reply.playlistName).slice(0, 80) : ""
  }, 200, request, env);
}

// ── Plays and hearts on share links ──────────────────────────────────────
// POST /listen { id, kind: "play" | "heart", pos } from a share page, no
// token: counted only for a song that really is shared (its public record
// exists), with each visitor known only by a hash of the day, their
// address and browser -- never the address -- so a repeat play within half
// an hour counts once and hearts stop at 20 a day. POST /listens (owner,
// token) sums them up per song: plays, hearts, this week, and the moments
// loved most (in 5-second buckets). Rows live in D1 (binding LISTENS).

const LISTEN_REPEAT_MS = 30 * 60 * 1000;
const LISTEN_HEARTS_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const _sharedTracks = new Map();   // track id -> { ok, until }, per isolate

async function isSharedTrack(env, id) {
  const hit = _sharedTracks.get(id);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok;
  try {
    ok = !!(await readShare(env, "track", id));
  } catch (err) {
    return false;
  }
  _sharedTracks.set(id, { ok: ok, until: Date.now() + 10 * 60 * 1000 });
  return ok;
}

async function visitorId(request, env) {
  const parts = [
    cleanString(env.LISTEN_SALT) || cleanString(env.SONICVAULT_CLIENT_TOKEN) || "sonicvault",
    new Date().toISOString().slice(0, 10),
    request.headers.get("CF-Connecting-IP") || "",
    request.headers.get("User-Agent") || ""
  ].join("|");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts));
  return Array.from(new Uint8Array(digest)).slice(0, 8).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}

async function handleListen(request, env) {
  if (!env.LISTENS) return jsonResponse({ error: "Listen counts aren't set up." }, 503, request, env);
  const payload = await readJsonBody(request);
  const id = cleanString(payload && payload.id).slice(0, 80);
  const kind = payload && (payload.kind === "play" || payload.kind === "heart") ? payload.kind : "";
  if (!id || !kind) {
    return jsonResponse({ error: "Send a shared song's id, and play or heart." }, 400, request, env);
  }
  const pos = Number(payload.pos);
  if (kind === "heart" && !(isFinite(pos) && pos >= 0 && pos <= 3600)) {
    return jsonResponse({ error: "A heart needs the moment in the song." }, 400, request, env);
  }
  if (!(await isSharedTrack(env, id))) {
    return jsonResponse({ error: "That song isn't shared." }, 404, request, env);
  }
  const visitor = await visitorId(request, env);
  const now = Date.now();
  if (kind === "play") {
    const seen = await env.LISTENS.prepare(
      "SELECT 1 AS seen FROM events WHERE visitor = ? AND track = ? AND kind = 'play' AND at > ? LIMIT 1"
    ).bind(visitor, id, now - LISTEN_REPEAT_MS).first();
    if (seen) return jsonResponse({ ok: true, counted: false }, 200, request, env);
    await env.LISTENS.prepare(
      "INSERT INTO events (track, kind, visitor, at, pos) VALUES (?, 'play', ?, ?, NULL)"
    ).bind(id, visitor, now).run();
  } else {
    const today = await env.LISTENS.prepare(
      "SELECT COUNT(*) AS n FROM events WHERE visitor = ? AND track = ? AND kind = 'heart' AND at > ?"
    ).bind(visitor, id, now - DAY_MS).first();
    if (today && today.n >= LISTEN_HEARTS_PER_DAY) return jsonResponse({ ok: true, counted: false }, 200, request, env);
    await env.LISTENS.prepare(
      "INSERT INTO events (track, kind, visitor, at, pos) VALUES (?, 'heart', ?, ?, ?)"
    ).bind(id, visitor, now, Math.round(pos * 10) / 10).run();
  }
  return jsonResponse({ ok: true, counted: true }, 200, request, env);
}

async function handleListens(request, env) {
  if (!env.LISTENS) return jsonResponse({ tracks: {} }, 200, request, env);
  const weekAgo = Date.now() - 7 * DAY_MS;
  const counts = await env.LISTENS.prepare(
    "SELECT track, kind, COUNT(*) AS total, SUM(CASE WHEN at > ? THEN 1 ELSE 0 END) AS week, MAX(at) AS last FROM events GROUP BY track, kind"
  ).bind(weekAgo).all();
  const moments = await env.LISTENS.prepare(
    "SELECT track, CAST(pos / 5 AS INTEGER) AS bucket, COUNT(*) AS n FROM events WHERE kind = 'heart' GROUP BY track, bucket"
  ).all();
  const tracks = {};
  (counts.results || []).forEach(function (row) {
    const t = tracks[row.track] = tracks[row.track] || { plays: 0, playsWeek: 0, hearts: 0, heartsWeek: 0, last: 0, moments: [] };
    if (row.kind === "play") { t.plays = Number(row.total) || 0; t.playsWeek = Number(row.week) || 0; }
    if (row.kind === "heart") { t.hearts = Number(row.total) || 0; t.heartsWeek = Number(row.week) || 0; }
    t.last = Math.max(t.last, Number(row.last) || 0);
  });
  (moments.results || []).forEach(function (row) {
    if (tracks[row.track]) tracks[row.track].moments.push({ at: (Number(row.bucket) || 0) * 5, hearts: Number(row.n) || 0 });
  });
  Object.keys(tracks).forEach(function (id) {
    tracks[id].moments = tracks[id].moments.sort(function (a, b) { return b.hearts - a.hearts || a.at - b.at; }).slice(0, 5);
  });
  return jsonResponse({ tracks: tracks }, 200, request, env);
}

// ── Followers: a notice when there's a new song ──────────────────────────
// POST /follow { subscription } from a share page, no token: a browser's
// push subscription, kept only if it points at a real push service (see
// push.js), at most MAX_FOLLOWERS of them. POST /unfollow { endpoint }
// drops one. The owner (token) asks POST /followers for the count and
// POST /notify { id, title, body, url, after } to tell them about a shared
// song: MAX_NOTIFY_BATCH at a time, since a worker may make only so many
// requests per call -- the app repeats with `after` until `next` is null.
// A browser the push service says is gone (404, 410) is dropped.

const MAX_FOLLOWERS = 5000;
const MAX_NOTIFY_BATCH = 40;

// The VAPID key: the private scalar as base64url (the secret
// VAPID_PRIVATE_KEY, the form web-push tools use) and the public point (the
// var VAPID_PUBLIC_KEY, 65 bytes: 0x04, x, y), put together as a JWK.
function vapidFrom(env) {
  const d = cleanString(env.VAPID_PRIVATE_KEY);
  const publicKey = cleanString(env.VAPID_PUBLIC_KEY);
  if (!d || !publicKey) return null;
  let point;
  try { point = b64urlToBytes(publicKey); } catch (err) { return null; }
  if (point.length !== 65 || point[0] !== 4) return null;
  const privateJwk = { kty: "EC", crv: "P-256", x: bytesToB64url(point.slice(1, 33)), y: bytesToB64url(point.slice(33)), d: d };
  return { privateJwk, publicKey, subject: cleanString(env.VAPID_SUBJECT) || cleanString(env.SHARE_APP_URL) || "https://sonicvault.app" };
}

async function handleFollow(request, env) {
  if (!env.LISTENS) return jsonResponse({ error: "Following isn't set up." }, 503, request, env);
  const payload = await readJsonBody(request);
  const sub = payload && payload.subscription;
  const endpoint = cleanString(sub && sub.endpoint).slice(0, 1000);
  const p256dh = cleanString(sub && sub.keys && sub.keys.p256dh);
  const auth = cleanString(sub && sub.keys && sub.keys.auth);
  let keysOk = false;
  try { keysOk = b64urlToBytes(p256dh).length === 65 && b64urlToBytes(auth).length === 16; } catch (err) { keysOk = false; }
  if (!isPushEndpoint(endpoint) || !keysOk) {
    return jsonResponse({ error: "That isn't a browser push subscription." }, 400, request, env);
  }
  const count = await env.LISTENS.prepare("SELECT COUNT(*) AS n FROM followers").first();
  const known = await env.LISTENS.prepare("SELECT 1 AS known FROM followers WHERE endpoint = ?").bind(endpoint).first();
  if (!known && count && count.n >= MAX_FOLLOWERS) {
    return jsonResponse({ error: "This songwriter can't take more followers right now." }, 429, request, env);
  }
  await env.LISTENS.prepare(
    "INSERT INTO followers (endpoint, p256dh, auth, at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, at = excluded.at"
  ).bind(endpoint, p256dh, auth, Date.now()).run();
  return jsonResponse({ ok: true }, 200, request, env);
}

async function handleUnfollow(request, env) {
  if (!env.LISTENS) return jsonResponse({ ok: true }, 200, request, env);
  const payload = await readJsonBody(request);
  const endpoint = cleanString(payload && payload.endpoint).slice(0, 1000);
  if (endpoint) await env.LISTENS.prepare("DELETE FROM followers WHERE endpoint = ?").bind(endpoint).run();
  return jsonResponse({ ok: true }, 200, request, env);
}

async function handleFollowers(request, env) {
  if (!env.LISTENS) return jsonResponse({ count: 0, ready: false }, 200, request, env);
  const row = await env.LISTENS.prepare("SELECT COUNT(*) AS n FROM followers").first();
  return jsonResponse({ count: Number(row && row.n) || 0, ready: !!vapidFrom(env) }, 200, request, env);
}

async function handleNotify(request, env) {
  const vapid = vapidFrom(env);
  if (!env.LISTENS || !vapid) return jsonResponse({ error: "Notices aren't set up on the worker." }, 503, request, env);
  const payload = await readJsonBody(request);
  const id = cleanString(payload && payload.id).slice(0, 80);
  if (!id || !(await isSharedTrack(env, id))) {
    return jsonResponse({ error: "Share the song first, then tell your followers." }, 400, request, env);
  }
  const message = JSON.stringify({
    title: cleanString(payload.title).slice(0, 80) || "A new song",
    body: cleanString(payload.body).slice(0, 160) || "Tap to listen.",
    url: cleanString(payload.url).slice(0, 500),
    tag: "song-" + id
  });
  const after = Math.max(0, Number(payload.after) || 0);
  const rows = await env.LISTENS.prepare(
    "SELECT id, endpoint, p256dh, auth FROM followers WHERE id > ? ORDER BY id LIMIT ?"
  ).bind(after, MAX_NOTIFY_BATCH).all();
  const list = rows.results || [];
  let sent = 0;
  let removed = 0;
  let failed = 0;
  await Promise.all(list.map(async function (row) {
    let status = 0;
    try { status = await sendPush(row, message, vapid); } catch (err) { status = 0; }
    if (status >= 200 && status < 300) sent++;
    else if (status === 404 || status === 410) {
      removed++;
      await env.LISTENS.prepare("DELETE FROM followers WHERE id = ?").bind(row.id).run();
    } else failed++;
  }));
  const next = list.length === MAX_NOTIFY_BATCH ? list[list.length - 1].id : null;
  return jsonResponse({ sent: sent, removed: removed, failed: failed, next: next }, 200, request, env);
}

const EMBED_MODEL = "@cf/baai/bge-m3";
const MAX_EMBED_TEXTS = 16;
const MAX_EMBED_CHARS = 4000;

async function handleEmbed(request, env) {
  if (!env.AI) {
    return jsonResponse({ error: "Workers AI binding \"AI\" is not configured." }, 500, request, env);
  }
  const payload = await readJsonBody(request);
  const texts = payload && Array.isArray(payload.texts)
    ? payload.texts.map(function (text) { return cleanString(text).slice(0, MAX_EMBED_CHARS); })
    : [];
  if (!texts.length || texts.some(function (text) { return !text; })) {
    return jsonResponse({ error: "Send { texts: [...] } with at least one non-empty text." }, 400, request, env);
  }
  if (texts.length > MAX_EMBED_TEXTS) {
    return jsonResponse({ error: "Send at most " + MAX_EMBED_TEXTS + " texts at a time." }, 400, request, env);
  }
  let result;
  try {
    result = await env.AI.run(EMBED_MODEL, { text: texts });
  } catch (err) {
    return jsonResponse({ error: "Embedding failed.", details: cleanString(err && err.message) }, 502, request, env);
  }
  // Billed by input token, which the result's meta counts.
  const meta = (result && result.meta) || {};
  await recordUsage(env, "embed", EMBED_MODEL, {
    units: meta.cost_metric_name_1 === "input_tokens" ? meta.cost_metric_value_1 : 0,
    neurons: aiNeurons(result)
  });
  const vectors = result && Array.isArray(result.data) ? result.data : [];
  if (vectors.length !== texts.length) {
    return jsonResponse({ error: "Embedding returned " + vectors.length + " vectors for " + texts.length + " texts." }, 502, request, env);
  }
  return jsonResponse({ model: EMBED_MODEL, vectors: vectors }, 200, request, env);
}

// Overloaded (529), rate-limited (429) and server errors (5xx) are usually
// gone a moment later, so they are retried twice -- honouring retry-after
// when Anthropic sends one, capped so a request never hangs -- before the
// app is told. Anything else (a bad key, no credit, an unknown model) is
// returned at once.
const RETRYABLE_STATUS = [429, 500, 502, 503, 504, 529];
const RETRY_DELAYS_MS = [800, 2000];

async function callAnthropic(env, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": ANTHROPIC_VERSION
      },
      body: JSON.stringify(body)
    });
    if (response.ok || attempt >= RETRY_DELAYS_MS.length || !RETRYABLE_STATUS.includes(response.status)) {
      return response;
    }
    const retryAfter = Number(response.headers.get("retry-after"));
    const wait = Math.min(isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : RETRY_DELAYS_MS[attempt], 5000);
    console.warn("Anthropic " + response.status + ", retrying in " + wait + "ms");
    await response.body?.cancel();
    await new Promise(function (resolve) { setTimeout(resolve, wait); });
  }
}

// ── The daily spend cap ─────────────────────────────────────────────────
// A leaked token would otherwise mean unmetered spend on the owner's keys.
// Every paid call is counted in D1 (table ai_usage, made here on first use)
// before it goes out, and once the day's budget is spent the worker says
// no (429) until the next day. Claude calls are weighed by cost -- Haiku 1,
// anything larger 10 -- so naming an expensive model doesn't get round it.
// Days are UTC: they turn over at 8am in the Philippines. CLAUDE_DAILY_LIMIT
// and LYRIA_DAILY_LIMIT vars override the budgets. If the count itself
// fails, the call goes ahead: the cap is a safety net, not a gate.
const DAILY_LIMITS = { claude: 1000, lyria: 20, cover: 40 };
let usageTableMade = false;

function claudeWeight(model) {
  return /haiku/i.test(model) ? 1 : 10;
}

// The day's budget if this call is over it, otherwise 0.
async function overDailyLimit(env, kind, weight) {
  if (!env.LISTENS) return 0;
  const limit = Number(env[kind.toUpperCase() + "_DAILY_LIMIT"]) || DAILY_LIMITS[kind];
  const day = new Date().toISOString().slice(0, 10);
  try {
    if (!usageTableMade) {
      await env.LISTENS.prepare(
        "CREATE TABLE IF NOT EXISTS ai_usage (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, kind))"
      ).run();
      usageTableMade = true;
    }
    const row = await env.LISTENS.prepare(
      "INSERT INTO ai_usage (day, kind, n) VALUES (?1, ?2, ?3) ON CONFLICT (day, kind) DO UPDATE SET n = n + ?3 RETURNING n"
    ).bind(day, kind, weight).first();
    return row && row.n > limit ? limit : 0;
  } catch (err) {
    console.error("Daily usage count failed:", kind, cleanString(err && err.message));
    return 0;
  }
}

// ── The cost ledger ─────────────────────────────────────────────────────
// Like Daybook's: every paid AI call records what it used, per UTC day,
// feature and model, in D1 table llm_usage -- tokens for Claude (as Anthropic
// counts them: input apart from cache reads and cache writes), and units for
// the rest: seconds of audio for Whisper, images for FLUX, input tokens for
// embeddings, songs for Lyria -- and, for Workers AI, the neurons Cloudflare
// says each call cost (aiNeurons), since that is what it bills. Prices are
// applied by the app, from one rate table (js/data/costs.js), so the figure
// can be checked against it. Never throws: the ledger must not break the
// call it records.
const USAGE_TABLE_SQL = "CREATE TABLE IF NOT EXISTS llm_usage (day TEXT NOT NULL, feature TEXT NOT NULL, model TEXT NOT NULL, "
  + "calls INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, "
  + "cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, units REAL NOT NULL DEFAULT 0, neurons REAL NOT NULL DEFAULT 0, "
  + "PRIMARY KEY (day, feature, model))";
let ledgerTableMade = false;

function ledgerNumber(value) {
  const n = Number(value);
  return isFinite(n) && n > 0 ? n : 0;
}

async function makeLedgerTable(env) {
  if (ledgerTableMade) return;
  await env.LISTENS.prepare(USAGE_TABLE_SQL).run();
  ledgerTableMade = true;
}

// usage: { input, output, cacheRead, cacheWrite, units, neurons }, any of them.
async function recordUsage(env, feature, model, usage) {
  if (!env.LISTENS) return;
  const u = usage || {};
  try {
    await makeLedgerTable(env);
    await env.LISTENS.prepare(
      "INSERT INTO llm_usage (day, feature, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, units, neurons) "
      + "VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT (day, feature, model) DO UPDATE SET calls = calls + 1, "
      + "input_tokens = input_tokens + ?4, output_tokens = output_tokens + ?5, cache_read_tokens = cache_read_tokens + ?6, "
      + "cache_write_tokens = cache_write_tokens + ?7, units = units + ?8, neurons = neurons + ?9"
    ).bind(new Date().toISOString().slice(0, 10), feature, model,
      ledgerNumber(u.input), ledgerNumber(u.output), ledgerNumber(u.cacheRead), ledgerNumber(u.cacheWrite), ledgerNumber(u.units), ledgerNumber(u.neurons)).run();
  } catch (err) {
    console.error("Usage ledger write failed:", feature, model, cleanString(err && err.message));
  }
}

// The neurons a Workers AI result says it cost: FLUX and Whisper report them
// under usage, embeddings under meta. 0 when it doesn't say.
function aiNeurons(result) {
  const from = (result && result.usage) || (result && result.meta) || {};
  return ledgerNumber(from.neurons);
}

// Claude's usage block from a reply. Haiku 5.5 bills a prompt over 100K
// tokens on a dearer rate card, so such a call is kept as a model of its
// own, as Daybook does.
function recordClaudeUsage(env, feature, model, reply) {
  const u = reply && reply.usage;
  if (!u) return Promise.resolve();
  const usage = { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens };
  const prompt = ledgerNumber(usage.input) + ledgerNumber(usage.cacheRead) + ledgerNumber(usage.cacheWrite);
  return recordUsage(env, feature, model === "claude-haiku-5-5" && prompt > 100000 ? model + "/over-100k" : model, usage);
}

// POST /costs (owner, token) -> { rows: [every ledger row, oldest day
// first], today, budget: { claude: { used, limit }, lyria: { used, limit } } }
async function handleCosts(request, env) {
  if (!env.LISTENS) {
    return jsonResponse({ error: "The worker has no D1 binding \"LISTENS\" to keep the ledger in." }, 500, request, env);
  }
  const today = new Date().toISOString().slice(0, 10);
  let rows;
  try {
    await makeLedgerTable(env);
    rows = (await env.LISTENS.prepare(
      "SELECT day, feature, model, calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, units, neurons FROM llm_usage ORDER BY day, feature, model"
    ).all()).results || [];
  } catch (err) {
    return jsonResponse({ error: "Couldn't read the cost ledger.", details: cleanString(err && err.message) }, 502, request, env);
  }
  const budget = {};
  Object.keys(DAILY_LIMITS).forEach(function (kind) {
    budget[kind] = { used: 0, limit: Number(env[kind.toUpperCase() + "_DAILY_LIMIT"]) || DAILY_LIMITS[kind] };
  });
  try {
    const counted = (await env.LISTENS.prepare("SELECT kind, n FROM ai_usage WHERE day = ?1").bind(today).all()).results || [];
    counted.forEach(function (row) { if (budget[row.kind]) budget[row.kind].used = Number(row.n) || 0; });
  } catch (err) {
    // No ai_usage table yet: nothing counted today.
  }
  return jsonResponse({ rows: rows, today: today, budget: budget }, 200, request, env);
}

function dailyLimitResponse(kind, request, env) {
  const what = kind === "lyria" ? "song-making" : (kind === "cover" ? "release-cover" : "Claude");
  return jsonResponse(
    { error: "Today's " + what + " limit is used up. It starts again at 8am Philippine time (midnight UTC).", dailyLimit: true },
    429,
    request,
    env
  );
}

function handleOptions(request, env) {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(request, env)
  });
}

function jsonResponse(data, status, request, env) {
  const headers = corsHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

function corsHeaders(request, env) {
  const headers = new Headers();
  const origin = request.headers.get("Origin");
  const resolvedOrigin = getAllowedOriginForRequest(origin, env);
  headers.set("Access-Control-Allow-Origin", resolvedOrigin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  headers.set("Access-Control-Max-Age", "86400");
  headers.set("Vary", "Origin");
  return headers;
}

function isAllowedOrigin(request, env) {
  return !!getAllowedOriginForRequest(request.headers.get("Origin"), env);
}

function getAllowedOriginForRequest(origin, env) {
  const raw = cleanString(env.ALLOWED_ORIGIN);
  const allowed = raw
    ? raw.split(",").map(cleanString).filter(Boolean)
    : [];
  const normalizedOrigin = cleanString(origin);

  if (!allowed.length) return "*";
  if (!normalizedOrigin) return allowed[0];
  if (allowed.includes("*")) return "*";
  if (allowed.includes(normalizedOrigin)) return normalizedOrigin;
  return "";
}

function isAuthorized(request, env) {
  // No token set means nobody gets in, rather than everybody: a missing
  // secret would otherwise open the paid routes to anyone.
  const expectedToken = cleanString(env.SONICVAULT_CLIENT_TOKEN);
  if (!expectedToken) return false;
  const auth = cleanString(request.headers.get("Authorization"));
  return auth === "Bearer " + expectedToken;
}

function cleanString(value) {
  return String(value || "").trim();
}

// Anthropic's reason for refusing a call, for the app to show. A 403
// "Request not allowed" is about where the call came from: the Cloudflare
// data centre the worker ran in is in a region Anthropic doesn't serve
// (Hong Kong, for visitors from the Philippines). [placement] in
// wrangler.toml keeps the worker in the US so this shouldn't happen.
function anthropicReason(status, apiError, rawText) {
  const reason = cleanString(apiError.message) || cleanString(rawText).slice(0, 200) || "no details";
  if (status === 403 && /request not allowed/i.test(reason)) {
    return reason + " (Anthropic doesn't serve the region the worker ran in; check [placement] in wrangler.toml)";
  }
  return reason;
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

// How hard the models these routes default to think. A model named in the
// app's settings keeps its own default: Haiku 4.5 turns an effort setting
// away.
function effortFor(model, effort) {
  return model === MODEL_NAME || model === TRANSLATE_MODEL ? { effort: effort } : {};
}

// Haiku 5.5 runs safety filters that can decline a request: a normal 200
// with stop_reason "refusal", whose text may not match the schema.
function refusalMessage(data) {
  if (!data || data.stop_reason !== "refusal") return "";
  const category = cleanString(data.stop_details && data.stop_details.category);
  return "Claude declined this one" + (category ? " (" + category + ")" : "") + ". Try rewording the prompt or lyrics.";
}

function extractAnthropicText(data) {
  try {
    if (!Array.isArray(data.content)) return "";
    return data.content
      .filter(function (block) { return block && block.type === "text"; })
      .map(function (block) { return cleanString(block.text); })
      .join("")
      .trim();
  } catch (err) {
    return "";
  }
}

function extractJsonObject(text) {
  const raw = cleanString(text);
  if (!raw) throw new Error("Empty model response.");
  try {
    return JSON.parse(raw);
  } catch (err) {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("No JSON object found in response.");
    return JSON.parse(match[0]);
  }
}

function normalizeMetadata(data) {
  return {
    aiGenre: cleanString(data.aiGenre),
    aiMood: cleanString(data.aiMood),
    aiTheme: cleanString(data.aiTheme),
    aiEnergy: cleanString(data.aiEnergy),
    aiVocalStyle: cleanString(data.aiVocalStyle),
    aiEra: cleanString(data.aiEra),
    aiInstruments: Array.isArray(data.aiInstruments)
      ? data.aiInstruments.map(cleanString).filter(Boolean)
      : [],
    aiTags: Array.isArray(data.aiTags)
      ? data.aiTags.map(cleanString).filter(Boolean)
      : [],
    aiSummary: cleanString(data.aiSummary),
    coverStyle: cleanString(data.coverStyle).toLowerCase(),
    aiExplicit: Boolean(data.aiExplicit)
  };
}

function validateMetadata(data) {
  const requiredStrings = [
    "aiGenre",
    "aiMood",
    "aiTheme",
    "aiEnergy",
    "aiVocalStyle",
    "aiEra",
    "aiSummary",
    "coverStyle"
  ];

  for (const key of requiredStrings) {
    if (!data[key]) {
      throw new Error('Missing field "' + key + '".');
    }
  }

  if (!["High", "Medium", "Low"].includes(data.aiEnergy)) {
    throw new Error('Invalid value for "aiEnergy".');
  }

  if (!COVER_STYLES.includes(data.coverStyle)) {
    throw new Error('Invalid value for "coverStyle".');
  }

  if (!Array.isArray(data.aiInstruments)) {
    throw new Error('"aiInstruments" must be an array.');
  }

  if (!Array.isArray(data.aiTags)) {
    throw new Error('"aiTags" must be an array.');
  }

  if (typeof data.aiExplicit !== "boolean") {
    throw new Error('"aiExplicit" must be a boolean.');
  }
}
