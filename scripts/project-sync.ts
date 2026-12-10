import { readFileSync } from 'node:fs';
import { projectSyncAction } from '../src/pilot/projectSyncRules';
import { encodeBackup } from '../src/pilot/projectBackup';
import { currentVersion, versionModel } from '../src/pilot/project';

try {
  const { project, csv } = projectSyncAction(JSON.parse(readFileSync(0, 'utf8')));
  const version = currentVersion(project);
  process.stdout.write(JSON.stringify({
    archive: JSON.parse(encodeBackup({ projects: [project], activeId: project.id })),
    name: versionModel(project).name, version: version.number, ...(csv !== undefined && { csv }),
  }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error instanceof Error ? error.message : '无法验证项目数据。' }));
}
