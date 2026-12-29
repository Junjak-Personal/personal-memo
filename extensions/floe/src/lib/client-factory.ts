import { getPreferenceValues, LocalStorage } from "@raycast/api";
import { PersonalMemoClient } from "./api-client";
import type { ExtensionPreferences, SessionStore } from "./types";

const raycastSessionStore: SessionStore = {
  async getItem(key: string): Promise<string | undefined> {
    const value = await LocalStorage.getItem<string>(key);
    return typeof value === "string" ? value : undefined;
  },
  async setItem(key: string, value: string): Promise<void> {
    await LocalStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    await LocalStorage.removeItem(key);
  },
};

export function readPreferences(): ExtensionPreferences {
  return getPreferenceValues<ExtensionPreferences>();
}

export function createClient(): PersonalMemoClient {
  const prefs = readPreferences();
  return new PersonalMemoClient({
    baseUrl: prefs.baseUrl,
    password: prefs.password,
    storage: raycastSessionStore,
  });
}
