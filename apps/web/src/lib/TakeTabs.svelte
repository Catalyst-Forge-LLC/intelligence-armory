<script lang="ts">
  import Tabs from "$lib/Tabs.svelte";
  import { view } from "$lib/mode.svelte";

  const drive = { href: "/take", label: "Copy to a drive" };
  const stick = { href: "/usb", label: "Stick that starts a computer" };
  const bag = { href: "/bag", label: "Small bag" };
</script>

<Tabs label="Take it" tabs={view.mode === "advanced" ? [drive, stick, bag] : [drive, stick]} />
