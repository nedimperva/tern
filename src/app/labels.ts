// A label's own name: "Mistral" for Clients/Mistral, as the sidebar and the picker say it (idea 183).

import { createMemo, createRoot } from "solid-js";
import { shortLabels } from "../folderTree";
import { folders } from "./state";

const names = createRoot(() => createMemo(() => shortLabels(folders().filter((f) => f.role === "label").map((f) => f.name))));
/** What a row or a conversation calls the label; its full path is the tooltip. */
export const labelName = (path: string) => names().get(path) ?? path;
