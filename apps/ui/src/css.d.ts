/** 部品に付いてくる CSS は、文字列として読み込む（scripts/build.ts の loader） */
declare module '*.css' {
  const text: string;
  export default text;
}
