#!/usr/bin/env node
/**
 * Encrypt player-guide HTML files and team pages for the team-only page.
 *
 * Passphrase is read from PLAYERS_GUIDE_PASSPHRASE, or prompted interactively.
 * Plaintext HTML lives only in private-players/ (gitignored).
 * Team pages live in private-players/pages/.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PRIVATE_DIR = path.join(ROOT, "private-players");
const IDS_PATH = path.join(PRIVATE_DIR, ".ids.json");
const CONFIG_PATH = path.join(__dirname, "guide-config.json");
const RANKING_CATEGORIES = ["batting", "running", "pitching", "fielding"];

function readConfig() {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  if (!raw.outputDir || typeof raw.outputDir !== "string") {
    throw new Error("guide-config.json is missing outputDir");
  }
  return {
    outputDir: raw.outputDir,
    iterations: Number(raw.iterations) || 600000,
    catalogFile: raw.catalogFile || "catalog.enc.json",
    dataDir: raw.dataDir || "data",
    pagesDir: raw.pagesDir || "pages",
  };
}

function askHidden(query) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      reject(new Error("Passphrase is required. Set PLAYERS_GUIDE_PASSPHRASE or run in a terminal."));
      return;
    }
    stdout.write(query);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (ch) => {
      if (ch === "\n" || ch === "\r" || ch === "\u0004") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        stdout.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        stdin.setRawMode(false);
        stdout.write("\n");
        process.exit(1);
      } else if (ch === "\u007f" || ch === "\b") {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readPassphrase() {
  const fromEnv = process.env.PLAYERS_GUIDE_PASSPHRASE;
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const typed = await askHidden("Passphrase: ");
  if (!typed) {
    throw new Error("Passphrase is empty.");
  }
  return typed;
}

function b64(buf) {
  return Buffer.from(buf).toString("base64");
}

function deriveKey(passphrase, salt, iterations) {
  return crypto.pbkdf2Sync(passphrase, salt, iterations, 32, "sha256");
}

function encryptUtf8(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: b64(iv),
    data: b64(Buffer.concat([encrypted, tag])),
  };
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html) {
  return decodeEntities(String(html || "").replace(/<[^>]+>/g, ""));
}

function firstMatch(html, regex) {
  const match = html.match(regex);
  return match ? stripTags(match[1]) : "";
}

function classContent(html, className) {
  const regex = new RegExp(
    `<(div|span|h1|h2|h3|p)([^>]*\\bclass=["'][^"']*\\b${className}\\b[^"']*["'][^>]*)>([\\s\\S]*?)<\\/\\1>`,
    "i"
  );
  const match = html.match(regex);
  return match ? stripTags(match[3]) : "";
}

function isGenericLabel(text) {
  const value = String(text || "").trim();
  if (!value) return true;
  return /PLAYER'?S\s*GUIDE|PLAYER\s*HIGHLIGHTS|PLAYER\s*PROFILE|PLAYER\s*SCOUTING|SCOUTING\s*REPORT|BATTING|PITCHING|HIGHLIGHTS|SEASON|TEAM\s*STATS/i.test(
    value
  );
}

function usableName(text) {
  const value = String(text || "").trim();
  if (!value || isGenericLabel(value)) return "";
  return value;
}

function latinReading(text) {
  const value = String(text || "").trim();
  return /^[A-Za-z][A-Za-z .'-]*$/.test(value) ? value : "";
}

function headingName(fragment) {
  const withoutReading = String(fragment || "").replace(/<span[\s\S]*?<\/span>/gi, "");
  return usableName(stripTags(withoutReading));
}

function captured(html, regex) {
  const match = html.match(regex);
  return match ? match[1] : "";
}

function extractMeta(html, fallbackLabel) {
  const name =
    usableName(firstMatch(html, /<div class="player-info">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i)) ||
    usableName(classContent(html, "player-name")) ||
    headingName(captured(html, /<(?:section|div|header)[^>]*class="[^"]*\bprofile\b[^"]*"[^>]*>[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i)) ||
    headingName(captured(html, /<(?:section|div|header)[^>]*class="[^"]*\bprofile\b[^"]*"[^>]*>[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/i)) ||
    headingName(captured(html, /<header[^>]*class="[^"]*\bhero\b[^"]*"[^>]*>[\s\S]*?<h1[^>]*>([\s\S]*?)<\/h1>/i)) ||
    headingName(captured(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i)) ||
    fallbackLabel;

  const h1SpanReading = latinReading(
    firstMatch(html, /<h1[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i)
  );

  const reading =
    latinReading(classContent(html, "reading")) ||
    latinReading(classContent(html, "roman")) ||
    latinReading(classContent(html, "player-en")) ||
    latinReading(classContent(html, "english")) ||
    h1SpanReading ||
    "";

  const position =
    classContent(html, "position") ||
    classContent(html, "player-role") ||
    classContent(html, "role");

  const initials =
    classContent(html, "player-photo") ||
    classContent(html, "photo") ||
    classContent(html, "avatar") ||
    name.slice(0, 2);

  const seasonSource =
    firstMatch(html, /<b>シーズン：<\/b>([\s\S]*?)<\/p>/i) ||
    classContent(html, "season") ||
    html;
  const seasonYear = firstMatch(seasonSource, /(\d{4})\s*年?/) || firstMatch(html, /(\d{4})\s*SEASON/i);
  const season = firstMatch(html, /<b>シーズン：<\/b>([\s\S]*?)<\/p>/i) || seasonYear;

  return { name, reading, position, initials, season };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function extractAssignedObject(script, name) {
  const marker = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*`);
  const match = marker.exec(script);
  if (!match) return null;
  const start = match.index + match[0].length;
  if (script[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = start; i < script.length; i += 1) {
    const ch = script[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = true;
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const literal = script.slice(start, i + 1);
        return Function(`"use strict"; return (${literal});`)();
      }
    }
  }
  return null;
}

function rankingCardsHtml(items) {
  return items
    .map(([name, values]) => {
      const rows = String(values)
        .split("|")
        .map((entry, index) => {
          const trimmed = entry.trim();
          const split = trimmed.lastIndexOf(" ");
          const player = split >= 0 ? trimmed.slice(0, split) : trimmed;
          const value = split >= 0 ? trimmed.slice(split + 1) : "";
          return (
            `<div class="rank-row${index === 0 ? " first" : ""}">` +
            `<span class="rank-no">${index + 1}</span>` +
            `<span class="player">${escapeHtml(player)}</span>` +
            `<span class="rank-value">${escapeHtml(value)}</span>` +
            `</div>`
          );
        })
        .join("");
      return (
        `<section class="rank-card">` +
        `<h3>${escapeHtml(name)}<span>TOP 5</span></h3>` +
        rows +
        `</section>`
      );
    })
    .join("");
}

function categoryHasCards(html, category) {
  const regex = new RegExp(
    `<div[^>]*\\bid=["']${category}["'][^>]*>([\\s\\S]*?)<\\/div>`,
    "i"
  );
  const match = html.match(regex);
  return Boolean(match && /rank-card/.test(match[1]));
}

function expandTeamStatsHtml(html, sourceLabel) {
  let output = html;
  const scriptMatch = output.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i);
  const rankings = scriptMatch ? extractAssignedObject(scriptMatch[1], "rankings") : null;

  if (rankings) {
    for (const category of RANKING_CATEGORIES) {
      const items = rankings[category];
      if (!Array.isArray(items) || items.length === 0) {
        throw new Error(`Team stats source ${sourceLabel} is missing ${category} rankings.`);
      }
      const cards = rankingCardsHtml(items);
      const emptyGrid = new RegExp(
        `<div([^>]*\\bid=["']${category}["'][^>]*)>\\s*<\\/div>`,
        "i"
      );
      if (!emptyGrid.test(output) && !categoryHasCards(output, category)) {
        throw new Error(`Team stats source ${sourceLabel} is missing #${category} container.`);
      }
      output = output.replace(emptyGrid, `<div$1>${cards}</div>`);
    }
    output = output.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  }

  for (const category of RANKING_CATEGORIES) {
    if (!categoryHasCards(output, category)) {
      throw new Error(
        `Team stats source ${sourceLabel} does not contain rendered ${category} ranking cards.`
      );
    }
  }

  if (/<script\b/i.test(output)) {
    throw new Error(`Team stats source ${sourceLabel} still contains a script after expansion.`);
  }

  for (const category of RANKING_CATEGORIES) {
    if (!new RegExp(`href=["']#${category}["']`, "i").test(output)) {
      throw new Error(`Team stats source ${sourceLabel} is missing #${category} category link.`);
    }
  }

  return output;
}

function extractPageMeta(html, fallbackTitle) {
  const title =
    firstMatch(html, /<title[^>]*>([\s\S]*?)<\/title>/i) ||
    firstMatch(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
    fallbackTitle;
  const heading =
    firstMatch(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
    title;
  const season = firstMatch(html, /(\d{4})\s*SEASON/i) || firstMatch(html, /(\d{4})\s*年/) || "";
  return { title, heading, season };
}

function loadIdMap() {
  if (!fs.existsSync(IDS_PATH)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(IDS_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveIdMap(map) {
  fs.writeFileSync(IDS_PATH, JSON.stringify(map, null, 2) + "\n", "utf8");
}

function listHtmlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".html"))
    .sort((a, b) => a.localeCompare(b, "ja"));
}

function listSourceHtml() {
  if (!fs.existsSync(PRIVATE_DIR)) {
    throw new Error("private-players/ was not found. Create it and add completed HTML files.");
  }
  return listHtmlFiles(PRIVATE_DIR);
}

function assignId(idMap, usedIds, key) {
  if (!idMap[key]) {
    let id;
    do {
      id = crypto.randomBytes(8).toString("hex");
    } while (usedIds.has(id));
    idMap[key] = id;
    usedIds.add(id);
  }
  return idMap[key];
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value) + "\n", "utf8");
}

function encryptRecord(html, key) {
  const enc = encryptUtf8(html, key);
  return {
    v: 1,
    iv: enc.iv,
    data: enc.data,
  };
}

async function main() {
  const config = readConfig();
  const passphrase = await readPassphrase();
  const sources = listSourceHtml();
  if (sources.length === 0) {
    throw new Error("No HTML files found in private-players/.");
  }

  const pagesRoot = path.join(PRIVATE_DIR, config.pagesDir);
  const pageSources = listHtmlFiles(pagesRoot);

  const idMap = loadIdMap();
  const usedIds = new Set(Object.values(idMap));
  const players = [];
  const pages = [];

  for (const fileName of sources) {
    const id = assignId(idMap, usedIds, fileName);
    const html = fs.readFileSync(path.join(PRIVATE_DIR, fileName), "utf8");
    const meta = extractMeta(html, `player-${players.length + 1}`);
    if (!meta.name || /^player-\d+$/.test(meta.name) || isGenericLabel(meta.name)) {
      throw new Error(`Could not extract a player name from ${fileName}`);
    }
    players.push({
      id,
      source: fileName,
      html,
      ...meta,
    });
  }

  for (const fileName of pageSources) {
    const key = `${config.pagesDir}/${fileName}`;
    const id = assignId(idMap, usedIds, key);
    const rawHtml = fs.readFileSync(path.join(pagesRoot, fileName), "utf8");
    const html = expandTeamStatsHtml(rawHtml, key);
    const meta = extractPageMeta(html, fileName.replace(/\.html$/i, ""));
    pages.push({
      id,
      source: key,
      html,
      kind: "team-stats",
      title: meta.title,
      heading: meta.heading,
      season: meta.season,
    });
  }

  saveIdMap(idMap);

  const salt = crypto.randomBytes(16);
  const key = deriveKey(passphrase, salt, config.iterations);
  const outputRoot = path.join(ROOT, config.outputDir);
  const dataRoot = path.join(outputRoot, config.dataDir);
  ensureDir(dataRoot);

  const catalogPlayers = players
    .map((player) => ({
      id: player.id,
      name: player.name,
      reading: player.reading,
      position: player.position,
      initials: player.initials,
      season: player.season,
      file: `${config.dataDir}/${player.id}.enc.json`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));

  const catalogPages = pages.map((page) => ({
    id: page.id,
    kind: page.kind,
    title: page.title,
    heading: page.heading,
    season: page.season,
    file: `${config.dataDir}/${page.id}.enc.json`,
  }));

  const catalogPayload = JSON.stringify({
    v: 2,
    players: catalogPlayers,
    pages: catalogPages,
  });
  const catalogEnc = encryptUtf8(catalogPayload, key);
  writeJson(path.join(outputRoot, config.catalogFile), {
    v: 1,
    kdf: "PBKDF2-SHA256",
    cipher: "AES-GCM",
    iter: config.iterations,
    salt: b64(salt),
    iv: catalogEnc.iv,
    data: catalogEnc.data,
  });

  const keep = new Set();
  for (const record of [...players, ...pages]) {
    const outName = `${record.id}.enc.json`;
    keep.add(outName);
    writeJson(path.join(dataRoot, outName), encryptRecord(record.html, key));
  }

  for (const existing of fs.readdirSync(dataRoot)) {
    if (existing.endsWith(".enc.json") && !keep.has(existing)) {
      fs.unlinkSync(path.join(dataRoot, existing));
    }
  }

  console.log(
    `Encrypted ${players.length} player file(s) and ${pages.length} team page(s) into ${config.outputDir}/`
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
