/**
 * @fileoverview Match Open Archives event labels to record groups independently of lifespan rules.
 * @module services/open-archives/archive-event-group
 */
import { classifyEventKind } from '../genealogy/match-compare.js';
import { foldWords } from '../genealogy/name-folding.js';
import type { RecordGroup } from '../genealogy/records.js';

/** A registration can identify a specific register without naming a life event. */
export function archiveEventGroup(event: string | undefined): RecordGroup {
  const label = foldWords(event ?? '').replace(/^OTHER /u, '');
  if (
    label.includes('GEVANGENISREGISTER') ||
    label.includes('NEDERGERECHTEN') ||
    label.includes('RECHTBANK') ||
    label.includes('RECHTERLIJK') ||
    label === 'VONNIS' ||
    label === 'PROCES' ||
    label === 'RECHTSZITTING' ||
    label === 'HUIS VAN BEWARING AKTEN'
  )
    return 'court';
  if (
    label.includes('MILITIEREGISTER') ||
    label.includes('MILITIEREGISTRATIE') ||
    label.startsWith('MILITIE ') ||
    label.startsWith('MILITAIREN ') ||
    label.startsWith('GARNIZOENREGISTER ')
  )
    return 'military';
  if (label === 'DTB DOPEN') return 'birth';
  if (label === 'ATTESTATIES DOOPSGEZINDEN') return 'other';
  if (label === 'TESTAMENT') return 'probate';
  if (label === 'DOODSBRIEFJES AKTEN') return 'death';
  if (label === 'EMIGRANTEN INSCHRIJVING' || label.startsWith('VERTROKKEN PERSONEN '))
    return 'migration';
  const kind = classifyEventKind(event);
  if (kind === 'baptism') return 'birth';
  if (kind === 'burial') return 'death';
  if (kind === 'registration') return 'other';
  return kind;
}
