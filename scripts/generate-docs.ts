import path from 'node:path';
import { Application } from 'typedoc';
import ts from 'typescript';

const app = await Application.bootstrapWithPlugins();
const roots = app.options.getValue('entryPoints');
const compilerOptions = app.options.getCompilerOptions(app.logger);
const program = ts.createProgram([...app.options.getFileNames()], compilerOptions);

/**
 * TypeDoc にコンパイラが見つけたソースを渡し、minimatch 11 で削除された glob API を経由しない。
 * @returns {import('typedoc').DocumentationEntryPoint[]} 設定したディレクトリ内のソースファイル
 */
function getSourceEntryPoints() {
  return program.getRootFileNames()
    .filter((file) => roots.some((root) => path.resolve(file).startsWith(`${path.resolve(root)}${path.sep}`)))
    .filter((file) => !file.endsWith('.d.ts'))
    .map((file) => ({
      displayName: path.relative('src', file).replaceAll('\\', '/').replace(/\.[^.]+$/, ''),
      sourceFile: program.getSourceFile(file),
      program,
    }));
}

app.getDefinedEntryPoints = getSourceEntryPoints;
const project = await app.convert();
if (!project || !project.children?.length || app.logger.hasErrors()) {
  throw new Error('TypeDoc が API ドキュメントを生成できませんでした');
}
app.validate(project);
await app.generateOutputs(project);
if (app.logger.hasErrors()) process.exitCode = 1;
