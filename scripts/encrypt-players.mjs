#!/usr/bin/env node
/**
 * Encrypt player-guide HTML files for the team-only page.
 *
 * Passphrase is read from PLAYERS_GUIDE_PASSPHRASE, or prompted interactively.
 * Plaintext HTML lives only in private-players/ (gitignored).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PRIVATE_DIR = path.join(ROOT, "private-players");
const IDS_PATH = path.join(PRIVATE_DIR, ".ids.json");
const CONFIG_PATH = path.join(__dirname, "guide-config.json");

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

function firstMatch(html, regex) {
  const match = html.match(regex);
  return match ? decodeEntities(match[1].replace(/<[^>]+>/g, "")) : "";
}

function extractMeta(html, fallbackLabel) {
  const name =
    firstMatch(html, /<div class="player-info">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i) ||
    firstMatch(html, /<section class="profile">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/i) ||
    firstMatch(html, /<h2[^>]*>([\s\S]*?)<\/h2>/i) ||
    fallbackLabel;
  const reading =
    firstMatch(html, /<div class="reading">([\s\S]*?)<\/div>/i) ||
    firstMatch(html, /<div class="roman">([\s\S]*?)<\/div>/i);
  const position =
    firstMatch(html, /<span class="position">([\s\S]*?)<\/span>/i) ||
    firstMatch(html, /<div class="role">([\s\S]*?)<\/div>/i);
  const initials =
    firstMatch(html, /<div class="player-photo">([\s\S]*?)<\/div>/i) ||
    firstMatch(html, /<div class="photo">([\s\S]*?)<\/div>/i) ||
    name.slice(0, 2);
  const season =
    firstMatch(html, /<b>シーズン：<\/b>([\s\S]*?)<\/p>/i) ||
    firstMatch(html, /(\d{4})\s*SEASON/i);
  return { name, reading, position, initials, season };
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

function listSourceHtml() {
  if (!fs.existsSync(PRIVATE_DIR)) {
    throw new Error("private-players/ was not found. Create it and add completed HTML files.");
  }
  return fs
    .readdirSync(PRIVATE_DIR)
    .filter((name) => name.toLowerCase().endsWith(".html"))
    .sort((a, b) => a.localeCompare(b, "ja"));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value) + "\n", "utf8");
}

async function main() {
  const config = readConfig();
  const passphrase = await readPassphrase();
  const sources = listSourceHtml();
  if (sources.length === 0) {
    throw new Error("No HTML files found in private-players/.");
  }

  const idMap = loadIdMap();
  const usedIds = new Set(Object.values(idMap));
  const players = [];

  for (const fileName of sources) {
    if (!idMap[fileName]) {
      let id;
      do {
        id = crypto.randomBytes(8).toString("hex");
      } while (usedIds.has(id));
      idMap[fileName] = id;
      usedIds.add(id);
    }
    const html = fs.readFileSync(path.join(PRIVATE_DIR, fileName), "utf8");
    const meta = extractMeta(html, `player-${players.length + 1}`);
    players.push({
      id: idMap[fileName],
      source: fileName,
      html,
      ...meta,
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

  const catalogPayload = JSON.stringify({
    v: 1,
    players: catalogPlayers,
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
  for (const player of players) {
    const enc = encryptUtf8(player.html, key);
    const outName = `${player.id}.enc.json`;
    keep.add(outName);
    writeJson(path.join(dataRoot, outName), {
      v: 1,
      iv: enc.iv,
      data: enc.data,
    });
  }

  for (const existing of fs.readdirSync(dataRoot)) {
    if (existing.endsWith(".enc.json") && !keep.has(existing)) {
      fs.unlinkSync(path.join(dataRoot, existing));
    }
  }

  console.log(`Encrypted ${players.length} player file(s) into ${config.outputDir}/`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
