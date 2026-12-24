// Les modules de connexion restent utilisables sans l'éditeur : la traduction y est injectée.
type T = (message: string, ...args: (string | number | boolean)[]) => string;
let impl: T = (m, ...a) => m.replace(/\{(\d+)\}/g, (_, i) => String(a[+i]));
export const setTranslator = (f: T) => { impl = f; };
export const t: T = (m, ...a) => impl(m, ...a);
