import type { WorkspaceSample } from "../schemas";

export function watchContent(sample: WorkspaceSample) {
	const selector =
		sample.entry === "page"
			? '.bn-editor[contenteditable="true"]'
			: sample.entry === "canvas"
				? ".tl-canvas"
				: null;
	if (!selector || typeof MutationObserver === "undefined") return;
	const startPath = location.pathname;
	let frame = 0;
	const observer = new MutationObserver(check);
	const timer = setTimeout(stop, 30_000);
	function stop() {
		clearTimeout(timer);
		observer.disconnect();
		cancelAnimationFrame(frame);
	}
	function check() {
		if (location.pathname !== startPath) return stop();
		if (frame || !selector) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			const element = document.querySelector(selector);
			if (!element?.getClientRects().length) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (location.pathname !== startPath) return stop();
				if (!element.isConnected) return check();
				stop();
				const ms = Math.round(performance.now());
				if (ms > 120_000) return;
				if (sample.entry === "page") {
					sample.editableMs = ms;
					const count = element.querySelectorAll(".bn-block-outer").length;
					sample.blocks =
						count < 100 ? "under100" : count < 1_000 ? "100-999" : "1000plus";
				} else {
					sample.canvasMs = ms;
				}
			});
		});
	}
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["contenteditable"],
	});
	check();
	return stop;
}
