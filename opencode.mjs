// Magpie and OpenCode 1.x entry: only plugin functions, because every
// function export is treated as a plugin and non-function exports are refused.
// One package serves five providers: dtmaas, tokenhub, zhipuai, zhipu-qingyan, bailian.
export {
  DtmaasPlugin,
  TokenhubPlugin,
  ZhipuPlugin,
  ZhipuQingyanPlugin,
  BailianPlugin,
} from "./index.mjs";
