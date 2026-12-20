import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import en from "./locales/en";
import ko from "./locales/ko";

// Add another locale by importing its resource and registering its canonical language tag here.
export const messages = defineTranslations({ resources: { en, ko } });

export function useMessages() {
  return useTranslation(messages);
}

export type Translate = ReturnType<typeof useMessages>["t"];
