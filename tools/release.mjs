#!/usr/bin/env node
// Интерактивный релиз Universal Marker — запуск через tools/release.bat.
//
// Показывает текущую версию, последние коммиты и незакоммиченное, предлагает
// следующую версию (CalVer ГГГГ.ММ.Микро, счётчик месяца сбрасывается), затем
// по вводу пользователя прописывает версию во все места и делает
// git add → commit → push. Публикация (GF) после пуша — автоматическая.
//
// Сообщение коммита вводится вручную: готовое сообщение выдаёт ассистент
// после каждой правки.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import readline from "node:readline/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "universal.user.js");
const README = path.join(ROOT, "README.md");
const README_RU = path.join(ROOT, "README.ru.md");

const CHECK_FILES = ["universal.user.js", "tools/prepare-gf.mjs"];

const NO = new Set(["n", "no", "т", "нет"]);

function readVersion() {
  const m = readFileSync(SCRIPT, "utf8").match(/^\/\/ @version\s+(\S+)/m);
  return m ? m[1] : "";
}

// CalVer ГГГГ.ММ.Микро — счётчик месяца сбрасывается
function suggestVersion(cur) {
  const p = (cur || "").match(/\d+/g) || [];
  const y = Number(p[0]) || 0;
  const mo = Number(p[1]) || 0;
  const n = Number(p[2]) || 0;
  const today = new Date();
  const ty = today.getFullYear();
  const tm = today.getMonth() + 1;
  if (y !== ty || mo !== tm) return ty + "." + String(tm).padStart(2, "0") + ".0";
  return ty + "." + String(tm).padStart(2, "0") + "." + (n + 1);
}

// Замена с проверкой: паттерн должен найтись ровно один раз
function editFile(file, re, replacer, name) {
  const text = readFileSync(file, "utf8");
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  const n = (text.match(g) || []).length;
  if (n !== 1) throw new Error(name + ": найдено совпадений " + n + ", ожидалось 1");
  writeFileSync(file, text.replace(g, replacer), "utf8");
}

function bumpVersion(ver) {
  editFile(SCRIPT, /^\/\/ @version[^\S\n]*\S+/m, () => "// @version      " + ver, "@version");
  editFile(
    SCRIPT,
    /(const CURRENT_VERSION[\s\S]*?\|\|\s*")[^"]*(";)/,
    (m, a, b) => a + ver + b,
    "CURRENT_VERSION",
  );
  editFile(README, /^> Version: \S+/m, () => "> Version: " + ver, "README.md");
  editFile(README_RU, /^> Версия: \S+/m, () => "> Версия: " + ver, "README.ru.md");
}

function git(args, inherit = false) {
  const p = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (p.error) throw p.error;
  if (p.status !== 0) {
    const msg = ((p.stderr || "") + (p.stdout || "")).trim();
    throw new Error(msg || "git " + args.join(" ") + " — код " + p.status);
  }
  return p.stdout || "";
}

function recentCommits(n = 5) {
  const out = git(["log", "-" + n, "--date=format:%d.%m.%Y", "--pretty=format:%h|%ad|%s"]);
  return out.split(/\r?\n/).map((line) => {
    const [h, d, ...rest] = line.split("|");
    return { h, d, s: rest.join("|") };
  }).filter((r) => r.h);
}

function dirtyFiles() {
  return git(["status", "--porcelain"]).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

// Прошлый релиз = коммит, в котором менялась строка @version
function lastRelease() {
  try {
    const hash = git(["log", "-1", "--format=%H", "-G^// @version", "--", "universal.user.js"]).trim();
    if (!hash) return null;
    const body = git(["show", hash + ":universal.user.js"]);
    const ver = (body.match(/^\/\/ @version\s+(\S+)/m) || [])[1] || "—";
    const date = git(["log", "-1", "--date=format:%d.%m.%Y", "--pretty=format:%ad", hash]).trim();
    return { hash, ver, date };
  } catch {
    return null;
  }
}

function commitsSince(hash) {
  if (!hash) return "?";
  try {
    return git(["rev-list", "--count", hash + "..HEAD"]).trim();
  } catch {
    return "?";
  }
}

const pad = (s) => String(s).padEnd(18);

function runChecks() {
  console.log("Проверка синтаксиса...");
  let bad = 0;
  for (const f of CHECK_FILES) {
    const p = spawnSync("node", ["--check", path.join(ROOT, f)], { encoding: "utf8" });
    if (p.status === 0) {
      console.log("  ok  " + f);
    } else {
      bad++;
      console.log("  FAIL " + f);
      const out = ((p.stdout || "") + (p.stderr || "")).trim();
      if (out) console.log(out.split("\n").map((l) => "      " + l).join("\n"));
    }
  }
  return bad === 0;
}

async function main() {
  try {
    process.stdout.reconfigure?.({ encoding: "utf-8" });
    process.stderr.reconfigure?.({ encoding: "utf-8" });
  } catch {}

  if (!readFileSync(SCRIPT, "utf8")) {
    console.log("Не найден universal.user.js — запускайте release.bat из репозитория.");
    return 1;
  }
  const gitOk = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (gitOk.status !== 0) {
    console.log("Git не найден. Установите Git: https://git-scm.com");
    return 1;
  }

  console.log();
  console.log("=== Universal Marker — релиз ===");
  console.log();

  const cur = readVersion() || "—";
  const rel = lastRelease();
  const depLine = rel ? rel.ver + " · GitHub · " + rel.date : "нет данных";

  console.log("  " + pad("Локальная версия") + "  " + cur);
  console.log("  " + pad("Последний релиз") + "  " + depLine);
  console.log("  " + pad("Новых коммитов") + "  " + commitsSince(rel && rel.hash));
  console.log();

  const commits = recentCommits();
  if (commits.length) {
    console.log("  Последние коммиты:");
    for (const c of commits) console.log("    " + c.h + "  " + c.d + "  " + c.s);
    console.log();
  }

  const dirty = dirtyFiles();
  if (dirty.length) {
    console.log("  " + pad("Незакоммичено") + "  " + dirty.length + " файл(ов) — попадут в коммит");
    for (const f of dirty) console.log("    " + f);
    console.log();
  }

  const nxt = suggestVersion(cur);
  console.log("  " + pad("Следующая версия") + "  " + nxt);
  console.log();

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // если ввод закрылся (EOF) — не зависаем, а выходим
  const ask = (q) =>
    Promise.race([
      rl.question(q),
      new Promise((_, reject) => rl.once("close", () => reject(new Error("input closed")))),
    ]);
  let ver, msg;
  try {
    const ans = (await ask("Использовать " + nxt + "? [Y/n] ")).trim();
    ver = NO.has(ans.toLowerCase()) ? (await ask("Введите версию: ")).trim() : nxt;
    if (!ver || /\s/.test(ver)) {
      console.log("Версия не указана — отмена.");
      return 1;
    }
    msg = (await ask("Сообщение коммита: ")).trim();
    if (!msg) {
      console.log("Сообщение пустое — отмена.");
      return 1;
    }
  } catch {
    console.log();
    console.log("Отмена.");
    return 1;
  } finally {
    rl.close();
  }

  console.log();
  if (!runChecks()) {
    console.log();
    console.log("Синтаксис с ошибками — коммит остановлен.");
    return 1;
  }

  console.log();
  console.log("Прописываю версию " + ver + " ...");
  try {
    bumpVersion(ver);
  } catch (e) {
    console.log("Не удалось обновить версию: " + e.message);
    return 1;
  }

  console.log("Коммичу...");
  try {
    git(["add", "-A"]);
    git(["commit", "-m", msg], true);
  } catch (e) {
    console.log("Ошибка коммита: " + e.message);
    return 1;
  }

  console.log("Пушу...");
  try {
    git(["push"], true);
  } catch (e) {
    console.log("Коммит готов, но push не прошёл: " + e.message);
    console.log("Допушите вручную: git push");
    return 1;
  }

  console.log();
  console.log("Готово. Action соберёт публичную копию, Greasy Fork опубликует автоматически.");
  return 0;
}

process.exit(await main());
