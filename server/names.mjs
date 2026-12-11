// Fills the names from office.json into the office's own rules (office/rehber.md):
// {{boss}} → "bossName", {{owner}} → "ownerName".
import { officeSettings } from './building.mjs';

export const fillNames = (text) => {
  const o = officeSettings();
  return text.replaceAll('{{boss}}', o.bossName || 'The Boss').replaceAll('{{owner}}', o.ownerName || 'the owner');
};
