// What stands at an address below a project: the project, one of its lines of work, or a mission.
import { html } from '../dom.js';
import { currentMission, state, ui } from '../store.js';
import { linePage } from './line.js';
import { missionPage } from './mission.js';
import { projectPage } from './project.js';

const gone = (what, href, back) => html`<div class="page narrow"><div class="empty tall"><h1>${what} không còn trên bảng</h1><p>Có thể đã bị xoá. Mã nguồn trong thư mục dự án thì không bị xoá theo.</p><a class="btn" href="${href}">${back}</a></div></div>`;

export function workspacePage() {
  const { workspaceId, missionId, threadId } = ui.route;
  const project = state.workspaces.get(workspaceId);
  if (!project) return gone('Dự án này', '#/', 'Về Tổng quan');
  const home = `#/w/${project.id}`;
  if (missionId) {
    const mission = currentMission();
    return mission ? missionPage(mission, project) : gone('Nhiệm vụ này', home, `Về ${project.name}`);
  }
  if (threadId) {
    const thread = state.threads.get(threadId);
    return thread ? linePage(thread, project) : gone('Luồng việc này', home, `Về ${project.name}`);
  }
  return projectPage(project);
}
