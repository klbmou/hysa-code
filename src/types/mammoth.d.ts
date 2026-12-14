declare module 'mammoth' {
  interface MammothResult {
    value: string;
    messages: unknown[];
  }
  interface ExtractRawTextOptions {
    buffer?: Buffer;
    path?: string;
  }
  const mammoth: {
    extractRawText(options: ExtractRawTextOptions): Promise<MammothResult>;
    [key: string]: unknown;
  };
  export = mammoth;
}
