<script lang="ts">
	import { REPORT_DETAILS_MAX, REPORT_REASONS, type ReportTargetType } from '$lib/reports';

	interface Props {
		targetType: ReportTargetType;
		targetId: string;
	}
	let { targetType, targetId }: Props = $props();
	let sending = $state(false);
	let done = $state(false);
	let message = $state('');

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const form = new FormData(event.currentTarget as HTMLFormElement);
		sending = true;
		message = '';
		try {
			const res = await fetch('/api/v1/reports', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(Object.fromEntries(form))
			});
			const data = await res.json();
			done = res.ok;
			message = data.message ?? data.error;
		} catch {
			message = 'Could not send the report. Please try again.';
		} finally {
			sending = false;
		}
	}
</script>

<details class="ah-report">
	<summary>⚑ report</summary>
	{#if !done}
		<form method="POST" action="/api/v1/reports" onsubmit={submit}>
			<input type="hidden" name="target_type" value={targetType} />
			<input type="hidden" name="target_id" value={targetId} />
			<select name="reason" aria-label="Report reason" required>
				{#each REPORT_REASONS as reason (reason.value)}
					<option value={reason.value}>{reason.label}</option>
				{/each}
			</select>
			<input
				type="text"
				name="details"
				maxlength={REPORT_DETAILS_MAX}
				placeholder="Details (optional)"
				aria-label="Report details"
			/>
			<button class="ah-btn sm" type="submit" disabled={sending}>Send report</button>
		</form>
	{/if}
	<div role="status">{message}</div>
</details>

<style>
	.ah-report {
		font-size: 10px;
		color: #9d9d9d;
	}
	summary {
		cursor: pointer;
	}
	form {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 6px;
	}
	select,
	input[type='text'] {
		background: #101010;
		border: 1px solid #2b2b2b;
		border-radius: 8px;
		color: #f8f5e9;
		padding: 5px 8px;
		font-size: 11px;
	}
</style>
