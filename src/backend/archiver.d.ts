import type { Archiver, ArchiverOptions } from 'archiver';

declare module 'archiver' {
  export const ZipArchive: new (options?: ArchiverOptions) => Archiver;
}
