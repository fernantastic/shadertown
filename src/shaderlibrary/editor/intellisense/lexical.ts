export const maskNonCode = (source: string) => source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\.|[^"\\])*(?:"|$)/g, text => text.replace(/[^\r\n]/g, ' '));
