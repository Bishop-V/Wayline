import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editorLayers, editZoom } from '../src/editor/editor-layers.ts';

// Zoomed out past the edit zoom, the editor shows only the basemap: nothing that can be edited stays drawn.
for (const theme of ['light', 'dark'] as const) {
  test(`every editable layer starts at the edit zoom (${theme})`, () => {
    for (const layer of editorLayers(theme)) {
      if (layer.id === 'editor-wash') continue;
      assert.ok((layer.minzoom ?? 0) >= editZoom, `${layer.id} draws below zoom ${editZoom}`);
    }
  });

  test(`closer-zoom layers keep their own start (${theme})`, () => {
    const quiet = editorLayers(theme).find((layer) => layer.id === 'editor-vertices-quiet');
    assert.equal(quiet?.minzoom, 18.5);
  });

  test(`lines with no type of their own are plain grey, not red dashes (${theme})`, () => {
    const dash = editorLayers(theme).find((layer) => layer.id === 'editor-line-dash');
    assert.ok(dash && 'filter' in dash);
    assert.ok(!JSON.stringify(dash.filter).includes('untagged'));
    const colours = JSON.stringify(editorLayers(theme).map((layer) => 'paint' in layer ? layer.paint : null));
    assert.ok(!/#d93a3a|#ff6b6b/i.test(colours));
  });
}
