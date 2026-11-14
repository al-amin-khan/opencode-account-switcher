import { Plugin } from "@opencode/plugin/tui";
import { install } from "./accounts.js";
export default Plugin.define({ id: "account-switcher.tui", setup: install });
