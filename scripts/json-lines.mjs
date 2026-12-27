// Writes a JSON object with one line for each entry of its lists and tables, so a text search that matches one entry
// shows that entry and not the whole file. Vite takes the line breaks out again when it builds the app.
export function jsonLines(data) {
  const parts = Object.entries(data).map(([key, value]) => {
    if (value === null || typeof value !== 'object') return `${JSON.stringify(key)}:${JSON.stringify(value)}`;
    const list = Array.isArray(value);
    const entries = list
      ? value.map((entry) => JSON.stringify(entry))
      : Object.entries(value).map(([name, entry]) => `${JSON.stringify(name)}:${JSON.stringify(entry)}`);
    const [open, close] = list ? '[]' : '{}';
    return `${JSON.stringify(key)}:${open}\n${entries.join(',\n')}\n${close}`;
  });
  return `{\n${parts.join(',\n')}\n}\n`;
}
