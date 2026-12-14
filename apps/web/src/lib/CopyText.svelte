<script lang="ts">
  import { onMount } from "svelte";

  let {
    text,
    display,
    label = "Copy",
    prominent = false,
  }: {
    text: string;
    /** Visible stand-in when the full value should stay available on hover and copy. */
    display?: string;
    label?: string;
    prominent?: boolean;
  } = $props();

  let shown = $derived(display ?? text);
  let textEl = $state<HTMLElement | null>(null);
  let copied = $state(false);
  let failed = $state(false);
  let selected = $state(false);
  let tip = $state<{ left: number; top: number } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function place(host: HTMLElement): void {
    if (!textEl) return;
    const truncated = textEl.scrollWidth > textEl.clientWidth + 1;
    if (!truncated && shown === text) {
      tip = null;
      return;
    }
    const rect = host.getBoundingClientRect();
    const maxWidth = Math.min(560, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxWidth - 12));
    const below = rect.bottom + 6;
    const top = below > window.innerHeight - 72 ? Math.max(8, rect.top - 72) : below;
    tip = { left, top };
  }

  function open(event: MouseEvent | FocusEvent): void {
    const host = event.currentTarget;
    if (host instanceof HTMLElement) place(host);
  }

  function close(): void {
    tip = null;
  }

  function fallbackCopy(value: string): boolean {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }

  function selectText(): boolean {
    if (!textEl) return false;
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(textEl);
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString().length > 0;
  }

  async function copyText(): Promise<void> {
    failed = false;
    selected = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = fallbackCopy(text);
      if (!copied) selected = selectText();
      failed = !copied && !selected;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      copied = false;
      failed = false;
      selected = false;
    }, 1600);
  }

  onMount(() => {
    const hide = () => {
      tip = null;
    };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<span class="copy-line" onmouseenter={open} onmouseleave={close} onfocusin={open} onfocusout={close}>
  <span
    class="copy-text"
    class:prominent
    bind:this={textEl}
    aria-label={shown === text ? undefined : text}
  >{shown}</span>
  <button type="button" class="copy-btn" aria-label={label} onclick={copyText}>
    {copied ? "Copied" : selected ? "Selected" : failed ? "Failed" : "Copy"}
  </button>
  {#if tip}
    <span class="copy-tip" style="left: {tip.left}px; top: {tip.top}px" aria-hidden="true">{text}</span>
  {/if}
</span>
