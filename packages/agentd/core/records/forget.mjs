import { forgetProject as forgetJournal } from './journal.mjs';
import { forgetProject as forgetTasks } from './tasks.mjs';

export function forgetProject(project) {
  forgetJournal(project);
  forgetTasks(project);
}
