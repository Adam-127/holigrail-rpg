import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { openGame } from "./game.ts";
import type { ActionLog } from "./rules.ts";
import { RuleError } from "./rules.ts";

const databasePath = resolve(process.env.HOLIGRAIL_SAVE_PATH ?? ".local/game.sqlite");
mkdirSync(dirname(databasePath), { recursive: true });
using game = openGame(databasePath);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const lines = terminal[Symbol.asyncIterator]();

async function readLine(prompt: string): Promise<string | null> {
  process.stdout.write(prompt);
  const next = await lines.next();
  return next.done ? null : next.value.trim();
}

function showLog(log: ActionLog) {
  console.log(log.label);
  if (log.check) {
    const { roll, attribute, training, circumstance, total, difficulty, success } = log.check;
    console.log(`d20 ${roll}，属性 ${attribute}，受训 ${training}，情境 ${circumstance}，总值 ${total} / 难度 ${difficulty}。 ${success ? "成功" : "失败"}`);
  }
  for (const event of log.events) console.log(event.narrative);
}

try {
  const resumeId = process.argv[2];
  let view = resumeId ? game.getGame(resumeId) : game.startDemo();
  console.log(`\n${view.city} · ${view.scene}\n御主 ${view.player.name} / ${view.servant.className} ${view.servant.name}`);
  console.log(`${view.opening}\n存档编号 ${view.id}`);
  for (const log of view.history) showLog(log);
  while (!view.ending) {
    console.log(`\n时段 ${view.turn} · 令咒 ${view.commandSeals} · 已知线索 ${view.clues.map(({ title }) => title).join("、") || "暂无"}`);
    if (view.pact) {
      console.log(`盟约 ${view.pact.playerPromise} / ${view.pact.rivalPromise} · 截止时段 ${view.pact.deadline}`);
    }
    view.actions.forEach(({ label }, index) => console.log(`${index + 1}. ${label}`));
    const selected = await readLine("选择行动，或输入 0 保存离开 > ");
    if (selected === null || selected === "0") break;
    const index = Number(selected) - 1;
    const option = Number.isInteger(index) ? view.actions[index] : undefined;
    if (!option) {
      console.log("请选择列表中的行动编号。");
      continue;
    }
    const prepared = game.prepareAction(view.id, option.intent);
    console.log(prepared.risk);
    if (prepared.check) {
      console.log(`${prepared.check.ability} / ${prepared.check.skill}，难度 ${prepared.check.difficulty}`);
    }
    const confirmation = await readLine("回车结算，输入 n 返回 > ");
    if (confirmation === null) break;
    if (confirmation !== "") continue;
    const result = game.resolveAction(view.id, prepared.id);
    for (const log of result.game.history.slice(view.history.length)) showLog(log);
    view = result.game;
  }
  console.log(`\n已保存。续玩 npm run play:terminal -- ${view.id}`);
} catch (error) {
  if (!(error instanceof RuleError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  terminal.close();
}
