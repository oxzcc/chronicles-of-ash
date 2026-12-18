import { describe, expect, it } from "vitest";
import { getWorld } from "@ash/worlds";
import { completedBeats, partialSpeaker } from "../src/schema";

const R = getWorld("fantasy").rules;

describe("partialSpeaker", () => {
  it("ждёт, пока карточка дописана, и отдаёт её до конца ответа", () => {
    const head = '{"beats":[{"speaker":"Борн","text":"Чего надо?"}],"speaker":{"name":"Борн","race":"halforc","gender":"m","role":"трактирщик","look":"лысый';
    expect(partialSpeaker(head, R)).toBeUndefined();
    expect(partialSpeaker(head + ', фартук"}', R)).toBeUndefined();
    expect(partialSpeaker(head + ', фартук"},"changes":{"hp', R)).toMatchObject({ name: "Борн", race: "halforc" });
    expect(partialSpeaker('{"beats":[],"speaker":null,"changes":{', R)).toBeNull();
  });
});

describe("completedBeats", () => {
  it("отдаёт только закрытые объекты реплик и игнорирует скобки в строках", () => {
    const first = JSON.stringify({ speaker: "Сторож", text: 'На табличке написано "вход } закрыт".', finds: [{ ref: "c2", quote: "табличке" }] });
    const second = JSON.stringify({ speaker: null, text: "Он отступает." });
    const start = '{"beats":[' + first + ',';
    expect(completedBeats(start + second.slice(0, -1))).toMatchObject([{ speaker: "Сторож", refs: [{ ref: "c2" }] }]);
    expect(completedBeats(start + second + '],"changes":{')).toHaveLength(2);
  });
});
