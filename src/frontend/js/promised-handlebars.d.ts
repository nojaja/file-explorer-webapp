declare module 'promised-handlebars' {
  type Engine = typeof import('handlebars');

  export default function promisedHandlebars(
    handlebars: Engine,
    options?: { Promise?: PromiseConstructor },
  ): Pick<Engine, 'registerHelper'> & {
    compile(source: string): (context: object) => Promise<string>;
  };
}
