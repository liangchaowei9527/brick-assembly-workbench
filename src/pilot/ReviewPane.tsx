import { useState, type FormEvent } from 'react';
import { publish, publishReasons, recordReview, type Project, type Review, type SharedRole, type UpdateProject, type Version } from './project';
import type { Issue } from './model';
import { withRecordKeys } from './recordKeys';

type Props = {
  project: Project; version: Version; label: string; archived: boolean; busy: boolean; issues: Issue[];
  onUpdate: UpdateProject; shared?: { role: SharedRole; user?: string; ready: boolean };
};

export function ReviewPane({ project, version, label, archived, busy, issues, onUpdate, shared }: Props) {
  const [outcome, setOutcome] = useState<'pass' | 'revise'>('revise');
  const [error, setError] = useState('');
  const pending = issues.filter(issue => issue.severity === 'review');
  const reasons = !archived && !version.publishedAt ? publishReasons(project) : [];
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const canPublish = !archived && !version.publishedAt && (!shared || shared.role === 'publish');
  const showForm = !archived && !version.publishedAt && Boolean(version.instructionExportedAt)
    && (!shared || shared.role === 'review' && shared.ready);
  const reviews = withRecordKeys(version.reviews, ({ reviewer, date, outcome, step, notes, confirmedIds }) =>
    JSON.stringify([reviewer, date, outcome, step, notes, [...confirmedIds].sort()])).reverse();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const reviewer = String(data.get('reviewer')).trim();
    const notes = String(data.get('notes')).trim();
    const date = String(data.get('date'));
    const step = outcome === 'revise' ? Number(data.get('step')) : 0;
    if (!reviewer || (outcome === 'revise' && !notes)) {
      setError('请填写复搭人员，并在需返修时说明卡点。');
      return;
    }
    setError('');
    const review: Review = {
      reviewer, notes, date, outcome, ...(step ? { step } : {}),
      confirmedIds: data.getAll('confirmed').map(String),
    };
    if (await onUpdate(recordReview(project, review), `已为 ${label} 保存复搭记录。`, undefined, { type: 'review', review })) {
      form.reset();
      setOutcome('revise');
    }
  }

  return (
    <div className="release-body">
      <div className="publish-box">
        <div>
          <h4>发布状态</h4>
          {archived && <p className="muted">历史版本只读。</p>}
          {version.publishedAt && <p className="issue-empty">已于 {new Date(version.publishedAt).toLocaleString('zh-CN')} 发布。</p>}
          {reasons.length > 0 && <ul className="release-reasons">{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
          {!archived && !version.publishedAt && !reasons.length && <p className="issue-empty">本版本满足发布条件。</p>}
        </div>
        {canPublish && <button type="button" className="button primary" disabled={busy || reasons.length > 0 || Boolean(shared && !shared.ready)} onClick={() =>
          onUpdate(publish(project, new Date().toISOString()), `已发布 ${label}。`, undefined, { type: 'publish' })}>正式发布</button>}
      </div>
      {showForm && (
        <form className="review-form" onSubmit={submit}>
          <h4>记录本版本复搭</h4>
          <p className="muted">请根据该版本的试拼稿实物复搭，再记录通过或返修结果。</p>
          <fieldset disabled={busy} className="review-fields">
            <label className="pilot-control">复搭人员<input name="reviewer" required maxLength={80} readOnly={Boolean(shared)} defaultValue={shared?.user} /></label>
            <label className="pilot-control">复搭日期<input type="date" name="date" required max={today} defaultValue={today} /></label>
            <label className="pilot-control">结论<select name="outcome" value={outcome} onChange={event => setOutcome(event.target.value as typeof outcome)}>
              <option value="revise">需返修</option><option value="pass">通过</option>
            </select></label>
            <label className="pilot-control">关联步骤<select name="step" disabled={outcome === 'pass'}><option value="">整套 / 未指定</option>
              {version.steps.map((_, index) => <option value={index + 1} key={index}>第 {index + 1} 步</option>)}
            </select></label>
            <label className="pilot-control review-note">卡点或备注<textarea name="notes" rows={2} maxLength={1000} required={outcome === 'revise'} /></label>
            {pending.length > 0 && <fieldset className="manual-check"><legend>本次已人工确认</legend>
              {pending.map(issue => <label key={issue.id}><input type="checkbox" name="confirmed" value={issue.id} /> {issue.partId} · {issue.message}</label>)}
            </fieldset>}
            {error && <p role="alert" className="feedback error">{error}</p>}
            <div className="pilot-actions"><button type="submit" className="button">保存复搭记录</button></div>
          </fieldset>
        </form>
      )}
      <div className="review-history">
        <h4>本版本复搭记录</h4>
        {reviews.length ? <ol>{reviews.map(({ record: review, key }) => (
          <li key={key}>
            <strong>{review.outcome === 'pass' ? '通过' : '需返修'} · {review.reviewer} · {review.date}</strong>
            <p>{label}{review.step ? ` · 第 ${review.step} 步` : ''}{review.confirmedIds.length ? ` · 已确认 ${review.confirmedIds.length} 项` : ''}</p>
            {review.notes && <p>{review.notes}</p>}
          </li>
        ))}</ol> : <p className="muted">暂无复搭记录。</p>}
      </div>
    </div>
  );
}
