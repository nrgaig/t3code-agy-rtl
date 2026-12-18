// The part of the VS Code API the extension uses; there is no @types/vscode dependency.
declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }

  export type Event<T> = (listener: (event: T) => unknown) => Disposable;

  export class Uri {
    static parse(value: string): Uri;
    readonly scheme: string;
    readonly fsPath: string;
    toString(skipEncoding?: boolean): string;
  }

  export interface ExtensionContext {
    readonly extensionPath: string;
    readonly globalStorageUri: Uri;
    readonly subscriptions: Disposable[];
  }

  export enum ViewColumn {
    One = 1,
  }

  export interface Webview {
    html: string;
    readonly onDidReceiveMessage: Event<unknown>;
    postMessage(message: unknown): PromiseLike<boolean>;
  }

  export interface WebviewPanel extends Disposable {
    readonly webview: Webview;
    reveal(): void;
    readonly onDidDispose: Event<void>;
  }

  export namespace commands {
    function registerCommand(command: string, callback: () => unknown): Disposable;
  }

  export namespace window {
    function createWebviewPanel(
      viewType: string,
      title: string,
      showOptions: ViewColumn,
      options: {
        readonly enableScripts: boolean;
        readonly retainContextWhenHidden: boolean;
        readonly localResourceRoots: ReadonlyArray<Uri>;
      },
    ): WebviewPanel;
    function showWarningMessage(message: string): PromiseLike<unknown>;
    function showErrorMessage(message: string): PromiseLike<unknown>;
  }

  export namespace workspace {
    const workspaceFolders: ReadonlyArray<{ readonly uri: Uri }> | undefined;
  }

  export namespace env {
    function asExternalUri(target: Uri): PromiseLike<Uri>;
    function openExternal(target: Uri): PromiseLike<boolean>;
    const clipboard: {
      readText(): PromiseLike<string>;
      writeText(value: string): PromiseLike<void>;
    };
  }
}
