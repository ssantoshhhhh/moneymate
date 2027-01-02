export declare const PASS: '✅';
export declare const FAIL: '❌';
export declare function stripStatus(title: string): string;
export declare function titleFor(title: string, conclusion: string | null): string | null;
export declare function run(args: { github: unknown; context: unknown; core: unknown }): Promise<void>;
