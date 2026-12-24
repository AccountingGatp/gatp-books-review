import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { inventoryGrid } from '../lib/convert.js';
import { inventorySummary, inventoryDetail } from './fixtures.js';

// Execute the same bundled workbook writer and exporter used in the browser.
const ctx = vm.createContext({ console, setTimeout, clearTimeout, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer });
vm.runInContext(fs.readFileSync(new URL('../public/exceljs.min.js',import.meta.url),'utf8'),ctx);
const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
vm.runInContext(html.match(/<script id="export">([\s\S]*?)<\/script>/)[1]+';globalThis.XlsxExport=XlsxExport;',ctx);

test('inventory workbook exports numeric quantity and valuation without converting SKU or document number',async()=>{
  const end='2026-03-31',start='2026-03-01';
  const data=[inventoryGrid(inventorySummary(end),'inventory_summary','Client',{end}), inventoryGrid(inventoryDetail(start,end),'inventory_detail','Client',{start,end})];
  const wb=new ctx.ExcelJS.Workbook();
  ctx.XlsxExport.appendInventory(wb,data);
  const buf=await wb.xlsx.writeBuffer();
  const reopened=new ctx.ExcelJS.Workbook();
  await reopened.xlsx.load(buf);
  const a=reopened.getWorksheet('Inventory Valuation Summary'),b=reopened.getWorksheet('Inventory Valuation Detail');
  assert.equal(a.getCell('B5').value,'000123');
  assert.equal(a.getCell('C5').value,12.345);
  assert.equal(a.getCell('D6').value,123.45);
  assert.equal(b.getCell('C6').value,'000001');
  assert.match(a.getCell('A2').value,/2026-03-31/);
  assert.match(b.getCell('A2').value,/2026-03-01 to 2026-03-31/);
  const none=new ctx.ExcelJS.Workbook();
  ctx.XlsxExport.appendInventory(none,[]);
  assert.equal(none.worksheets.length,0);
});
