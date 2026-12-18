const textContentTypes = ['text/html', 'application/json', 'text/plain'];

/**
 * URL の書き換え対象を既知のテキスト応答に絞る。
 * @param {string | string[] | number | undefined | null} contentType 応答の Content-Type
 * @returns {boolean} URL を含み得るテキスト応答かどうか
 */
export function isTextResponse(contentType: string | string[] | number | undefined | null) {
  return textContentTypes.some((type) =>
    typeof contentType === 'string'
      ? contentType.includes(type)
      : Array.isArray(contentType) && contentType.includes(type),
  );
}
