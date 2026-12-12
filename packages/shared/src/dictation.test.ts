import { describe, expect, it } from "vite-plus/test";
import { dictationLanguages } from "./dictation.ts";

describe("dictationLanguages", () => {
  it("turns a browser's languages into the model's listed locales, in order, without repeats", () => {
    expect(dictationLanguages(["en-US", "en", "de"])).toEqual(["en-US", "de-DE"]);
    expect(dictationLanguages(["pt-PT", "pt", "fr-CA"])).toEqual(["pt-PT", "pt-BR", "fr-FR"]);
  });
  it("keeps at most three hints", () => {
    expect(dictationLanguages(["it", "ja", "ko", "nl", "sv"])).toEqual(["it-IT", "ja-JP", "ko-KR"]);
  });
  it("maps Spanish by region: Spain, the US, and Latin America for the rest", () => {
    expect(dictationLanguages(["es"])).toEqual(["es-ES"]);
    expect(dictationLanguages(["es-ES"])).toEqual(["es-ES"]);
    expect(dictationLanguages(["es-US"])).toEqual(["es-US"]);
    expect(dictationLanguages(["es-MX", "es-AR"])).toEqual(["es-419"]);
  });
  it("names Chinese, Norwegian, Hebrew and Filipino the way the model does", () => {
    expect(dictationLanguages(["zh-CN"])).toEqual(["cmn-Hans-CN"]);
    expect(dictationLanguages(["zh-HK"])).toEqual(["yue-Hant-HK"]);
    expect(dictationLanguages(["no", "iw", "tl"])).toEqual(["nb-NO", "he-IL", "fil-PH"]);
  });
  it("gives no hint for a language the model does not list, or for anything that is not a language tag", () => {
    expect(dictationLanguages(["zh-TW"])).toEqual([]);
    expect(dictationLanguages(["tlh", "", "en_US", 4, null, "en-US; drop table"])).toEqual([]);
  });
});
