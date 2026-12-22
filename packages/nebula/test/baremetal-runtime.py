"""Installer and checkpoint recovery tests using isolated host fixtures."""

import copy
import errno
import gzip
import io
import json
import shlex
import subprocess
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from baremetal_fixtures import (
    FACTS,
    SPEC,
    FakeAPI,
    FakeSSH,
    host_agent,
    installer,
    runner,
    storage,
    transport,
)


class DiskWithoutSerial(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        links = self.root / "disk"
        for kind in ("by-path", "by-partuuid"):
            (links / kind).mkdir(parents=True)
        self.path = links / "by-path/pci-0000:00:04.0"
        self.part = links / "by-partuuid/8cde4eb4-ccce-4a56-a2ab-021bfae02e87"
        self.device = self.root / "vda"
        self.partition = self.root / "vda3"
        self.device.touch()
        self.partition.touch()
        self.path.symlink_to(self.device)
        self.part.symlink_to(self.partition)
        patch_links = patch.object(storage, "DISK_LINKS", links)
        patch_links.start()
        self.addCleanup(patch_links.stop)
        self.disk = {"type": "disk", "path": str(self.device), "serial": None, "size": 40 * 1024**3}
        self.roots = [
            {"type": "lvm", "path": "/dev/dm-0"},
            {"type": "part", "path": str(self.partition)},
            self.disk,
        ]

    def discover(self):
        return storage.stable_disk(self.disk, roots=self.roots, devices=[self.disk])

    def test_existing_by_id_wins_even_without_serial(self):
        alias = storage.DISK_LINKS / "by-id/wwn-test"
        alias.parent.mkdir()
        alias.symlink_to(self.device)
        self.assertEqual(self.discover(), {**self.disk, "byId": str(alias)})
        self.assertEqual(storage.stable_disk(self.disk), self.discover())

    def test_host_discovery_with_legacy_lsblk_and_virtio_aliases(self):
        (self.path.parent / ("virtio-" + self.path.name)).symlink_to(self.device)
        with (
            patch.object(storage, "root_devices", return_value=self.roots),
            patch.object(host_agent.shutil, "which", return_value="pvs"),
            patch.object(
                host_agent,
                "json_command",
                side_effect=[
                    {"blockdevices": [self.disk]},
                    {"report": [{"pv": []}]},
                ],
            ),
            patch.object(
                storage,
                "json_command",
                return_value={"blockdevices": [self.disk, {"type": "rom", "path": "/dev/sr0"}]},
            ) as lsblk,
        ):
            disk = host_agent.discover_disk(SPEC)
            self.assertEqual(
                disk, {**self.disk, "byPath": str(self.path), "sourcePart": str(self.part)}
            )
            self.assertNotIn("MOUNTPOINTS", lsblk.call_args.args[0][-1])
            self.assertEqual(storage.workload_disks([]), [])
            lsblk.assert_called_once()
            storage.inventory()
            self.assertIn("MOUNTPOINTS", lsblk.call_args.args[0][-1])

    def test_reject_ambiguous_root_and_selectors(self):
        other = {"type": "disk", "path": "/dev/vdb"}
        for disk, roots, devices in [
            (self.disk, [], [self.disk]),
            (self.disk, [self.disk], [self.disk]),
            (self.disk, self.roots + [other], [self.disk]),
            (self.disk, self.roots, [self.disk, other]),
            (self.disk, self.roots + [{"type": "part", "path": "/dev/vda4"}], [self.disk]),
            ({**self.disk, "serial": "requested"}, self.roots, [self.disk]),
            ({**self.disk, "rm": True}, self.roots, [self.disk]),
            ({**self.disk, "ro": True}, self.roots, [self.disk]),
        ]:
            with self.subTest(disk=disk, roots=roots), self.assertRaises(ValueError):
                storage.stable_disk(disk, roots=roots, devices=devices)
        with self.assertRaises(ValueError):
            storage.stable_disk(self.disk)
        for link, wrong, correct in (
            (self.path, self.partition, self.device),
            (self.part, self.device, self.partition),
        ):
            link.unlink()
            with self.assertRaises(ValueError):
                self.discover()
            link.symlink_to(wrong)
            with self.assertRaises(ValueError):
                self.discover()
            link.unlink()
            link.symlink_to(correct)

    def test_efi_receipt_uses_the_same_path_and_serial_policies_are_strict(self):
        facts = {**FACTS, "disk": self.discover()}
        receipt = {"sourceBootEntries": [], "systemDisk": str(self.path)}
        installer.render_files(SPEC, facts, "ssh-ed25519 AAAA", receipt)
        with self.assertRaises(ValueError):
            installer.render_files(
                SPEC, facts, "ssh-ed25519 AAAA", {**receipt, "systemDisk": "/dev/vda"}
            )
        spec = copy.deepcopy(SPEC)
        spec["installation"]["disk"]["serial"] = "requested"
        with self.assertRaises(ValueError):
            installer.disk_selection_script(spec, facts)

    def test_installer_rechecks_identity_before_either_debconf_write(self):
        facts = {**FACTS, "uefi": False, "disk": self.discover()}
        script = installer.render_files(SPEC, facts, "ssh-ed25519 AAAA", {"uid": "test"})[
            "nebula/disk.sh"
        ].decode()
        # Substitute a temporary sysfs and regular files for the block devices.
        # Keep the actual installer guard and both debconf writes under test.
        node = self.root / "sys/block/vda"
        (node / "device").mkdir(parents=True)
        (node / "vda3").mkdir()
        (node / "vda3/partition").write_text("3\n")
        for flag in ("ro", "removable"):
            (node / flag).write_text("0\n")
        (node.parent / "sr0/device").mkdir(parents=True)
        mac = self.root / "sys/class/net/ens3/address"
        mac.parent.mkdir(parents=True)
        mac.write_text(facts["network"]["mac"] + "\n")
        size = self.root / "size"
        size.write_text(str(self.disk["size"]) + "\n")
        script = (
            script.replace("/sys/", "./sys/")
            .replace("[ -b ", "[ -f ")
            .replace("debconf-set ", "echo ")
            .replace(
                ". /nebula/logging.sh",
                "nebula_logging() { :; }\nblockdev() { cat size; }",
            )
        )

        def run():
            return subprocess.run(
                ["sh", "-c", script], cwd=self.root, capture_output=True, text=True
            )

        success = run()
        self.assertEqual(success.returncode, 0, success.stderr)
        self.assertEqual(
            success.stdout.splitlines(),
            [f"partman-auto/disk {self.device}", f"grub-installer/bootdev {self.device}"],
        )

        def refused():
            result = run()
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")

        for file in (size, node / "ro", node / "removable", mac):
            saved = file.read_text()
            file.write_text(str(self.disk["size"] + 512))
            refused()
            file.write_text(saved)
        extra = node.parent / "vdb/device"
        extra.mkdir(parents=True)
        refused()
        extra.rmdir()
        self.part.unlink()
        self.part.symlink_to(self.device)
        refused()


class Qualification(unittest.TestCase):
    def setUp(self):
        FakeSSH.installed, FakeSSH.crash_commit, FakeSSH.calls, FakeSSH.original_boot = (
            False,
            False,
            [],
            "source-boot",
        )
        self.request = {"uid": "request-123", "spec": copy.deepcopy(SPEC)}
        self.api = FakeAPI(
            {
                "metadata": {"resourceVersion": "1"},
                "data": {"uid": "request-123", "requestHash": "hash-123"},
            }
        )
        self.journal = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")

    def step(self, clock=lambda: 100):
        return runner.advance(self.journal, FakeSSH, clock)

    def test_job_restart_resumes_without_installing_twice(self):
        for _ in range(2):
            self.step()
        self.assertEqual(self.journal.status["phase"], "Staged")
        FakeSSH.crash_commit = True
        with self.assertRaises(RuntimeError):
            self.step()
        self.assertEqual(self.api.resource["data"]["phase"], "Installing")
        FakeSSH.crash_commit = False
        self.journal = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
        self.step()
        self.assertEqual(FakeSSH.calls.count("stage"), 1)
        FakeSSH.installed = True
        self.assertTrue(self.step())
        self.assertEqual(self.journal.status["phase"], "OSReady")
        self.assertEqual(self.api.resource["data"]["verifiedRequestHash"], "hash-123")
        self.assertTrue(self.step())
        self.assertEqual(FakeSSH.calls.count("stage"), 1)
        self.assertEqual(FakeSSH.calls.count("commit"), 2)
        self.assertTrue(
            all(
                path == "/api/v1/namespaces/default/configmaps/host-state"
                for _, path in self.api.actions
            )
        )

    def test_changed_profile_deadline_and_unknown_boot_never_reinstall(self):
        for _ in range(3):
            self.step()
        FakeSSH.original_boot = "unexpected-reboot"
        self.step()
        self.assertEqual(FakeSSH.calls.count("commit"), 1)
        with self.assertRaisesRegex(ValueError, "deadline"):
            self.step(lambda: 5000)
        self.request["spec"]["installation"]["rootSizeGiB"] = 20
        with self.assertRaisesRegex(ValueError, "changed"):
            self.step()
        self.assertEqual(FakeSSH.calls.count("stage"), 1)

    def test_management_binding_loss_fails_closed(self):
        class InstalledSSH(FakeSSH):
            def call(self, *args, **kwargs):
                return {"installed": {"uid": "old-request"}}

        with self.assertRaisesRegex(ValueError, "restore management state"):
            runner.advance(self.journal, InstalledSSH)
        for field in ("uid", "requestHash"):
            previous = self.api.resource["data"][field]
            self.api.resource["data"][field] = "foreign"
            with self.assertRaisesRegex(ValueError, "another request"):
                runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
            self.api.resource["data"][field] = previous
        self.assertEqual(FakeSSH.calls, [])

    def test_concurrent_journal_update_cannot_commit(self):
        for _ in range(2):
            self.step()
        self.api.resource["metadata"]["resourceVersion"] = "99"
        with self.assertRaisesRegex(RuntimeError, "conflict"):
            self.step()
        self.assertNotIn("commit", FakeSSH.calls)

    def test_diagnostics_survive_pod_restart_without_private_payloads(self):
        self.request["spec"]["installation"]["mirror"]["hostname"] = "private-mirror-fixture"
        with redirect_stdout(io.StringIO()) as output:
            self.step()
            self.step()
            self.step()
            self.step(lambda: 130)
        resumed = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
        events = resumed.status["events"]
        self.assertEqual(
            [event["event"] for event in events[:4]], ["phase-changed"] * 3 + ["kexec-scheduled"]
        )
        self.assertEqual(events[0]["sourceBootId"], "source-boot")
        self.assertEqual(events[-2]["event"], "waiting-for-installed-ssh")
        self.assertEqual(events[-2]["at"], 130)
        self.assertNotIn("private-mirror-fixture", output.getvalue())
        self.assertNotIn("knownHosts", json.dumps(events))
        self.assertNotIn("ssh-ed25519", json.dumps(events))
        self.assertEqual([json.loads(line) for line in output.getvalue().splitlines()], events)

    def test_connectivity_diagnostics_are_throttled_and_bounded_after_restart(self):
        with redirect_stdout(io.StringIO()):
            self.journal.diagnostic("waiting-for-installed-ssh", 100, error="SSH unavailable")
            actions = len(self.api.actions)
            resumed = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
            resumed.diagnostic("waiting-for-installed-ssh", 115, error="SSH unavailable")
            self.assertEqual(len(self.api.actions), actions + 1)  # refresh only
            for at in range(160, 160 + 60 * 140, 60):
                resumed.diagnostic(
                    "waiting-for-installed-ssh",
                    at,
                    error="SSH unavailable",
                    password="private-password-fixture",
                    privateKey="private-key-fixture",
                )
        events = resumed.status["events"]
        self.assertEqual(len(events), runner.MAX_DIAGNOSTIC_EVENTS)
        self.assertNotIn("private-", json.dumps(events))

    def test_unacknowledged_diagnostic_is_not_reported_as_persisted(self):
        self.api.resource["metadata"]["resourceVersion"] = "99"
        with redirect_stdout(io.StringIO()) as output, self.assertRaises(RuntimeError):
            self.journal.diagnostic("waiting-for-installed-ssh", 100)
        self.assertEqual(output.getvalue(), "")
        self.assertNotIn("events", self.journal.status)

    def test_logging_preserves_caller_permissions_and_records_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            log = root / "log"
            target = root / "target"
            log.mkdir()
            target.mkdir()
            boot = root / "boot-id"
            boot.write_text("public-boot-fixture\n")
            script = installer.INSTALLER_LOGGING.replace("/var/log", str(log))
            script = script.replace("/target" + str(log), str(target))
            script = script.replace("/proc/sys/kernel/random/boot_id", str(boot))
            script += "\numask 022\nbefore=$(umask)\nnebula_logging fixture\n"
            script += '[ "$(umask)" = "$before" ] || exit 99\n'
            script += "mkdir " + shlex.quote(str(root / "network-directory")) + "\nexit 7\n"
            result = subprocess.run(["/bin/sh", "-c", script], capture_output=True, text=True)
            self.assertEqual(result.returncode, 7, result.stderr)
            self.assertEqual((root / "network-directory").stat().st_mode & 0o777, 0o755)
            for path in (
                log / "nebula-installer.jsonl",
                target / "nebula-baremetal/installer.jsonl",
            ):
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                events = [json.loads(line) for line in path.read_text().splitlines()]
                self.assertEqual(events[-1]["exitCode"], 7)
                self.assertEqual(events[-1]["bootId"], "public-boot-fixture")

    def test_terminal_error_is_persisted_across_pods(self):
        self.journal.save(terminalError=True, lastError="inspection required")
        resumed = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
        with self.assertRaisesRegex(ValueError, "blocked"):
            runner.advance(resumed, FakeSSH)
        self.assertEqual(FakeSSH.calls, [])

    def test_blocked_restart_preserves_the_original_terminal_diagnostic(self):
        original = "SSH uefi-apply failed: host operation failed: OSError (EROFS, errno 30)"
        self.journal.save(terminalError=True, lastError=original)
        resumed = runner.Journal(self.api, "default", "host-state", self.request, "hash-123")
        actions = len(self.api.actions)
        with self.assertRaises(ValueError) as blocked:
            runner.advance(resumed, FakeSSH)
        with redirect_stdout(io.StringIO()) as output:
            self.assertTrue(runner.record_error(resumed, blocked.exception))
        self.assertEqual(json.loads(output.getvalue())["error"], original)
        self.assertEqual(resumed.status["lastError"], original)
        self.assertEqual(len(self.api.actions), actions)
        self.assertEqual(FakeSSH.calls, [])

    def test_host_error_retains_errno_without_private_exception_details(self):
        for code in (errno.EINVAL, errno.EROFS, errno.ENOSPC, errno.EIO):
            with self.subTest(errno=code):
                error = OSError(code, "private payload", "/private/credential")
                with (
                    patch.object(host_agent.sys, "argv", ["agent", "uefi-apply"]),
                    patch.object(host_agent.sys, "stdin", io.StringIO("{}")),
                    patch.object(host_agent.os, "geteuid", return_value=0),
                    patch.object(host_agent.os, "umask"),
                    patch.object(host_agent, "dispatch", side_effect=error),
                    redirect_stdout(io.StringIO()) as output,
                    self.assertRaises(SystemExit),
                ):
                    host_agent.main()
                response = json.loads(output.getvalue())
                self.assertTrue(response["terminal"])
                self.assertIn(errno.errorcode[code], response["error"])
                self.assertIn(f"errno {code}", response["error"])
                self.assertNotIn("private", response["error"])

    def test_mounted_keys_stay_private_and_pinned_trust_cannot_fall_back_to_tofu(self):
        with tempfile.TemporaryDirectory() as tmp:
            credentials = Path(tmp) / "credentials"
            scratch = Path(tmp) / "scratch"
            scratch.mkdir()
            for name in ("initial", "worker", "known-hosts"):
                (credentials / name).mkdir(parents=True)
                (credentials / name / "value").write_text(
                    "fixture" if name != "known-hosts" else ""
                )
            host = {"spec": copy.deepcopy(SPEC), "metadata": {"uid": "request-123"}}
            host["spec"]["ssh"].pop("trustOnFirstUse")
            host["spec"]["ssh"]["knownHostsSecretName"] = "pinned"
            with self.assertRaisesRegex(ValueError, "empty"):
                runner.SSH(host, scratch, credentials)
            (credentials / "known-hosts" / "value").write_text("bm-192-0-2-10 ssh-ed25519 AAAA\n")
            ssh = runner.SSH(host, scratch, credentials)
            self.assertTrue(ssh.strict)
            self.assertEqual((scratch / "initial").stat().st_mode & 0o777, 0o600)
            host["status"] = {"phase": "Installing"}
            with self.assertRaisesRegex(ValueError, "recorded SSH host keys"):
                runner.SSH(host, scratch, credentials)

    def test_disk_selection_rejects_ambiguity_and_small_disks(self):
        disk = {"type": "disk", "path": "/dev/vda", "size": 64 * 1024**3, "serial": "first"}
        other = {**disk, "path": "/dev/vdb", "serial": "second"}
        policy = {"minSizeGiB": 32}
        self.assertEqual(installer.select_disk([disk, other], {"/dev/vda"}, policy), disk)
        with self.assertRaises(ValueError):
            installer.select_disk([disk, other], {"/dev/vda", "/dev/vdb"}, policy)
        with self.assertRaises(ValueError):
            installer.select_disk([{**disk, "size": 1024}], {"/dev/vda"}, policy)
        self.assertEqual(
            installer.select_disk([disk, other], set(), {**policy, "serial": "second"}), other
        )

    def test_rescue_root_does_not_require_a_block_device(self):
        for kind in ("overlay", "tmpfs", "ramfs"):
            with patch.object(
                storage,
                "json_command",
                return_value={"filesystems": [{"source": kind, "fstype": kind}]},
            ) as query:
                self.assertEqual(storage.root_devices(), [])
                self.assertEqual(query.call_count, 1)

    def test_rescue_cleanup_rejects_shared_mounted_and_ambiguous_storage(self):
        array = {"path": "/dev/md0", "type": "raid0", "mountpoints": [None]}
        first = {
            "path": "/dev/vda",
            "type": "disk",
            "serial": "first",
            "children": [{"path": "/dev/vda1", "type": "part", "children": [array]}],
        }
        second = {
            "path": "/dev/vdb",
            "type": "disk",
            "serial": "second",
            "children": [{"path": "/dev/vdb1", "type": "part", "children": [array]}],
        }
        devices = [first, second]
        with self.assertRaisesRegex(ValueError, "outside"):
            storage.cleanup_plan(devices, ["first"])
        plan = storage.cleanup_plan(devices, ["first", "second"])
        self.assertEqual(plan.arrays, ("/dev/md0",))
        self.assertEqual(plan.partitions, ("/dev/vda1", "/dev/vdb1"))
        for mounted in ("/data", "[SWAP]"):
            array["mountpoints"] = [mounted]
            with self.assertRaisesRegex(ValueError, "mounted"):
                storage.cleanup_plan(devices, ["first", "second"])
        array["mountpoints"] = [None]
        for signature in ("LVM2_member", "crypto_LUKS"):
            first["children"][0]["fstype"] = signature
            with self.assertRaisesRegex(ValueError, "signatures"):
                storage.cleanup_plan(devices, ["first", "second"])
        first["children"][0].pop("fstype")
        with self.assertRaisesRegex(ValueError, "resolve"):
            storage.cleanup_plan(devices, ["missing"])
        with self.assertRaisesRegex(ValueError, "resolve"):
            storage.cleanup_plan([first, {**second, "serial": "first"}], ["first"])
        with self.assertRaisesRegex(ValueError, "holders"):
            storage.reject_unapproved_holders(devices, "/dev/vda")

    def test_cleanup_requires_rescue_and_loaded_kernel_then_only_writes_selected_devices(self):
        devices = [
            {
                "path": "/dev/vda",
                "type": "disk",
                "serial": "first",
                "children": [
                    {
                        "path": "/dev/vda1",
                        "type": "part",
                        "children": [{"path": "/dev/md0", "type": "raid0"}],
                    }
                ],
            },
            {"path": "/dev/vdb", "type": "disk", "serial": "untouched"},
        ]
        with (
            patch.object(storage, "root_devices", return_value=[]) as root,
            patch.object(storage, "inventory", return_value=devices),
            patch.object(storage.Path, "read_text", return_value="1") as loaded,
            patch.object(storage, "command") as execute,
        ):
            root.return_value = [{"path": "/dev/vda"}]
            with self.assertRaisesRegex(ValueError, "rescue"):
                storage.erase_from_rescue(["first"])
            root.return_value = []
            loaded.return_value = "0"
            with self.assertRaisesRegex(ValueError, "loaded replacement"):
                storage.erase_from_rescue(["first"])
            execute.assert_not_called()
            loaded.return_value = "1"
            storage.erase_from_rescue(["first"])
        self.assertEqual(
            [call.args[0] for call in execute.call_args_list],
            [
                ["mdadm", "--stop", "/dev/md0"],
                ["wipefs", "--all", "/dev/vda1"],
                ["wipefs", "--all", "/dev/vda"],
                ["udevadm", "settle"],
            ],
        )

    def test_inactive_raid_members_cannot_hide_shared_or_missing_disks(self):
        def disk(path, serial):
            return {
                "path": path,
                "type": "disk",
                "serial": serial,
                "children": [
                    {
                        "path": path + "1",
                        "type": "part",
                        "fstype": "linux_raid_member",
                        "raidUuid": "array-id",
                        "raidDevices": 2,
                    }
                ],
            }

        devices = [disk("/dev/vda", "first"), disk("/dev/vdb", "second")]
        with self.assertRaisesRegex(ValueError, "outside"):
            storage.cleanup_plan(devices, ["first"])
        with self.assertRaisesRegex(ValueError, "missing"):
            storage.cleanup_plan(devices[:1], ["first"])
        self.assertEqual(storage.cleanup_plan(devices, ["first", "second"]).arrays, ())

    def test_other_disks_cannot_be_erased_through_a_shared_volume_group(self):
        installer.validate_volume_groups(
            "/dev/vda", {"source": {"/dev/vda"}, "data": {"/dev/vdb"}}, "worker-vg"
        )
        with self.assertRaisesRegex(ValueError, "shares"):
            installer.validate_volume_groups(
                "/dev/vda", {"source": {"/dev/vda", "/dev/vdb"}}, "worker-vg"
            )
        with self.assertRaisesRegex(ValueError, "another disk"):
            installer.validate_volume_groups("/dev/vda", {"worker-vg": {"/dev/vdb"}}, "worker-vg")

    def test_kernel_floor_is_optional_and_rejects_unsafe_wire_values(self):
        with patch.object(host_agent, "command") as command:
            host_agent.verify_kernel(SPEC)
            command.assert_not_called()
        self.assertEqual(installer.kernel_setup_script(SPEC["installation"]), "")
        for value in [None, 113, "", "6.12.113-1\n", "6.12.113-1; reboot", "-1", "6" * 129]:
            with self.subTest(value=value), patch.object(host_agent, "stage") as stage:
                spec = copy.deepcopy(SPEC)
                spec["installation"]["minimumKernelVersion"] = value
                with self.assertRaisesRegex(ValueError, "kernel package version"):
                    host_agent.dispatch("stage", {"uid": "request-123", "spec": spec})
                stage.assert_not_called()

    def test_kernel_upgrade_failure_prevents_installation_receipt(self):
        spec = copy.deepcopy(SPEC)
        spec["installation"]["minimumKernelVersion"] = "6.12.113-1"
        files = installer.render_files(
            spec,
            FACTS,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        self.assertIn(
            b"apt-setup/services-select multiselect security, updates", files["preseed.cfg"]
        )
        late = files["nebula/late.sh"].decode()
        self.assertLess(late.index("apt-get update"), late.index("installed.json"))
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / "in-target"
            # Only this fixture runs: no target root, package manager or host is modified.
            target.write_text(
                "#!/bin/sh\n"
                'printf "%s\\n" "$*" >> "$TRACE"\n'
                'case "$*" in\n'
                '  *"apt-get update"*) exit "$INDEX_RESULT" ;;\n'
                '  *"apt-get install"*) exit "$INSTALL_RESULT" ;;\n'
                "  'dpkg-query -W -f=${Version} linux-image-amd64') printf '6.12.113-1\\n' ;;\n"
                '  "dpkg --compare-versions 6.12.113-1 ge 6.12.113-1") exit "$COMPARE_RESULT" ;;\n'
                "  *) exit 99 ;;\nesac\n"
            )
            target.chmod(0o755)
            trace = Path(temporary) / "trace"
            receipt = Path(temporary) / "receipt"
            script = "set -eu\n" + installer.kernel_setup_script(spec["installation"])
            script += "touch " + shlex.quote(str(receipt)) + "\n"
            for failure in ["INDEX_RESULT", "INSTALL_RESULT", "COMPARE_RESULT", None]:
                trace.write_text("")
                env = {
                    "PATH": temporary + ":/usr/bin:/bin",
                    "TRACE": str(trace),
                    "INDEX_RESULT": "0",
                    "INSTALL_RESULT": "0",
                    "COMPARE_RESULT": "0",
                }
                if failure:
                    env[failure] = "1"
                result = subprocess.run(["sh", "-c", script], env=env, capture_output=True)
                self.assertEqual(result.returncode == 0, failure is None, result.stderr)
                self.assertEqual(receipt.exists(), failure is None)
                calls = trace.read_text()
                self.assertIn("APT::Update::Error-Mode=any", calls)
                if failure != "INDEX_RESULT":
                    self.assertIn("--no-remove --no-install-recommends linux-image-amd64", calls)
                if failure is None:
                    self.assertIn("dpkg --compare-versions 6.12.113-1 ge 6.12.113-1", calls)

    def test_kernel_verification_checks_the_booted_package_not_the_metapackage(self):
        spec = copy.deepcopy(SPEC)
        spec["installation"]["minimumKernelVersion"] = "6.12.113-1"
        for version in ["6.12.107-1", "6.12.113-1", "6.12.114-1"]:
            calls = []

            def command(args, version=version, calls=calls):
                calls.append(args)
                if args[0] == "dpkg-query":
                    return version
                if version == "6.12.107-1":
                    raise subprocess.CalledProcessError(1, args)
                return ""

            with (
                patch.object(host_agent, "command", command),
                patch.object(host_agent.platform, "release", lambda: "fixture-amd64"),
            ):
                if version == "6.12.107-1":
                    with self.assertRaisesRegex(ValueError, "running kernel package"):
                        host_agent.verify_kernel(spec)
                else:
                    host_agent.verify_kernel(spec)
            self.assertEqual(
                calls[0], ["dpkg-query", "-W", "-f=${Version}", "linux-image-fixture-amd64"]
            )
            self.assertEqual(calls[1], ["dpkg", "--compare-versions", version, "ge", "6.12.113-1"])
        with patch.object(host_agent, "command", side_effect=subprocess.CalledProcessError(1, [])):
            with self.assertRaisesRegex(ValueError, "running kernel package"):
                host_agent.verify_kernel(spec)

    def test_installer_network_seed_and_private_cpio(self):
        files = installer.render_files(
            SPEC,
            FACTS,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        self.assertIn(b"preseed/late_command", files["preseed.cfg"])
        self.assertIn(b"2001:db8::10/64", files["nebula/uplink.network"])
        self.assertIn(b"Gateway=fe80::1", files["nebula/uplink.network"])
        self.assertNotIn(b"passwd -d", files["nebula/late.sh"])
        self.assertNotIn(b"partman-auto-lvm/guided_size string max", files["preseed.cfg"])
        self.assertIn(
            b"chmod 0644 /target/etc/systemd/network/10-nebula.network", files["nebula/late.sh"]
        )
        password_lines = [
            line
            for line in files["preseed.cfg"].decode().splitlines()
            if line.startswith("d-i passwd/root-password")
        ]
        self.assertEqual(len(password_lines), 2)
        self.assertEqual(password_lines[0].split()[-1], password_lines[1].split()[-1])
        self.assertGreater(len(password_lines[0].split()[-1]), 48)
        self.assertNotIn(b"k0s install", b"".join(files.values()))
        with tempfile.TemporaryDirectory() as tmp:
            for name, data in files.items():
                if name.endswith(".sh"):
                    target = Path(tmp) / Path(name).name
                    target.write_bytes(data)
                    subprocess.run(["sh", "-n", str(target)], check=True)
        archive = installer.cpio(
            {**files, "nebula/hostkeys/ssh_host_ed25519_key": b"private-test-payload"}
        )
        pos, unpacked = 0, {}
        while True:
            self.assertEqual(archive[pos : pos + 6], b"070701")
            fields = [int(archive[pos + 6 + i * 8 : pos + 14 + i * 8], 16) for i in range(13)]
            pos += 110
            name = archive[pos : pos + fields[11] - 1].decode()
            pos = (pos + fields[11] + 3) // 4 * 4
            content = archive[pos : pos + fields[6]]
            pos = (pos + fields[6] + 3) // 4 * 4
            if name == "TRAILER!!!":
                break
            if fields[1] & 0o170000 == 0o100000:
                self.assertEqual(fields[1] & 0o777, 0o600)
                unpacked[name] = content
        self.assertEqual(unpacked["preseed.cfg"], files["preseed.cfg"])
        self.assertEqual(gzip.decompress(gzip.compress(archive)), archive)

    def test_bootstrap_shell_is_valid(self):
        subprocess.run(["sh", "-n"], input=transport.BOOTSTRAP, text=True, check=True)

    def test_additional_ipv4_aliases_preserve_primary_network_and_installer_seed(self):
        spec, facts = copy.deepcopy(SPEC), copy.deepcopy(FACTS)
        aliases = ["192.0.2.11", "192.0.2.12", "198.51.100.20"]
        spec["additionalIpv4Addresses"] = aliases
        baseline = installer.render_files(
            SPEC,
            FACTS,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        # Already configured aliases can appear before the primary on the source.
        facts["network"]["addresses"] = ["192.0.2.11/24", "192.0.2.12/32"] + facts["network"][
            "addresses"
        ]
        original_facts = copy.deepcopy(facts)
        files = installer.render_files(
            spec,
            facts,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        self.assertEqual(facts, original_facts)
        network = files["nebula/uplink.network"].decode()
        added = "".join("Address=" + address + "/32\n" for address in aliases)
        self.assertEqual(
            network, baseline["nebula/uplink.network"].decode().replace("DNS=", added + "DNS=", 1)
        )
        for address in aliases:
            self.assertEqual(network.count("Address=" + address + "/"), 1)
        seed = files["preseed.cfg"].decode()
        self.assertIn("netcfg/get_ipaddress string 192.0.2.10", seed)
        self.assertIn("netcfg/get_netmask string 255.255.255.0", seed)
        self.assertIn("netcfg/get_gateway string 192.0.2.1", seed)
        self.assertEqual(files["nebula/late.sh"], baseline["nebula/late.sh"])
        facts["network"]["addresses"] = ["192.0.2.11/24", "2001:db8::10/64"]
        with self.assertRaisesRegex(ValueError, "besides the additional aliases"):
            installer.render_files(
                spec,
                facts,
                "ssh-ed25519 AAAA",
                {
                    "uid": "test",
                    "sourceBootEntries": FACTS["sourceBootEntries"],
                    "systemDisk": FACTS["disk"]["byId"],
                },
            )

    def test_empty_aliases_preserve_network_and_legacy_receipts(self):
        spec = {**SPEC, "additionalIpv4Addresses": []}
        original = installer.render_files(
            SPEC,
            FACTS,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        empty = installer.render_files(
            spec,
            FACTS,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        self.assertEqual(original["nebula/uplink.network"], empty["nebula/uplink.network"])
        legacy_fingerprint = "3f9c338edcb25b59ada6a4ae225a2feba35fa8d3d45deab9f5fad41716e98f94"
        self.assertEqual(installer.fingerprint(SPEC), legacy_fingerprint)
        self.assertEqual(installer.fingerprint(spec), legacy_fingerprint)
        self.assertNotEqual(
            installer.fingerprint({**SPEC, "additionalIpv4Addresses": ["192.0.2.11"]}),
            legacy_fingerprint,
        )

    def test_alias_validation_at_the_host_boundary_precedes_side_effects(self):
        for addresses in [
            None,
            "192.0.2.11",
            {},
            [1],
            [None],
            [""],
            ["192.0.2.11/32"],
            ["192.0.2.11/24"],
            ["2001:db8::1"],
            ["256.1.2.3"],
            ["01.2.3.4"],
            [" 192.0.2.11"],
            ["192.0.2.11\nGateway=192.0.2.1"],
            ["0.0.0.0"],
            ["0.1.2.3"],
            ["127.0.0.1"],
            ["169.254.1.1"],
            ["224.0.0.1"],
            ["240.0.0.1"],
            ["255.255.255.255"],
            [SPEC["address"]],
            ["192.0.2.11", "192.0.2.11"],
            [f"198.51.100.{i}" for i in range(65)],
        ]:
            with self.subTest(addresses=addresses), patch.object(host_agent, "probe") as probe:
                spec = {**SPEC, "additionalIpv4Addresses": addresses}
                with self.assertRaisesRegex(ValueError, "additionalIpv4Addresses"):
                    host_agent.dispatch("probe", {"uid": "test", "spec": spec})
                probe.assert_not_called()
                with self.assertRaisesRegex(ValueError, "additionalIpv4Addresses"):
                    installer.render_files(
                        spec,
                        FACTS,
                        "ssh-ed25519 AAAA",
                        {
                            "uid": "test",
                            "sourceBootEntries": FACTS["sourceBootEntries"],
                            "systemDisk": FACTS["disk"]["byId"],
                        },
                    )
        for addresses in [
            [],
            ["192.0.2.11", "10.0.0.1", "198.51.100.255"],
            [f"198.51.100.{i}" for i in range(64)],
        ]:
            host_agent.validate_spec({**SPEC, "additionalIpv4Addresses": addresses})

    def test_handoff_requires_all_aliases_as_usable_32s_on_the_primary_uplink(self):
        aliases = ["192.0.2.11", "192.0.2.12", "198.51.100.20"]
        spec = {**SPEC, "additionalIpv4Addresses": aliases}
        primary = {"family": "inet", "scope": "global", "local": SPEC["address"], "prefixlen": 24}
        extra = [{**primary, "local": address, "prefixlen": 32} for address in aliases]
        host_agent.verify_additional_ipv4_addresses(spec, [{"addr_info": [primary, *extra]}])
        for interfaces in [
            [{"addr_info": [primary, *extra[:-1]]}],
            [{"addr_info": [primary]}, {"addr_info": extra}],
            [{"addr_info": [primary, *extra[:-1], {**extra[-1], "prefixlen": 24}]}],
            [{"addr_info": [primary, *extra[:-1], {**extra[-1], "tentative": True}]}],
            [{"addr_info": [primary, *extra[:-1], {**extra[-1], "deprecated": True}]}],
            [{"addr_info": [primary, *extra[:-1], {**extra[-1], "scope": "link"}]}],
        ]:
            with (
                self.subTest(interfaces=interfaces),
                self.assertRaisesRegex(ValueError, "additional IPv4 /32"),
            ):
                host_agent.verify_additional_ipv4_addresses(spec, interfaces)

    def test_additional_workload_disks_use_stable_identity_and_require_explicit_erasure(self):
        spec, facts = copy.deepcopy(SPEC), copy.deepcopy(FACTS)
        spec["installation"]["disk"].update(
            {
                "serial": "os-disk",
                "eraseSerials": ["os-disk", "data-one", "data-two"],
                "workloadSerials": ["data-one", "data-two"],
            }
        )
        facts["workloadDisks"] = [
            {"serial": serial, "byId": "/dev/disk/by-id/virtio-" + serial, "size": 64 * 1024**3}
            for serial in ("data-one", "data-two")
        ]
        files = installer.render_files(
            spec,
            facts,
            "ssh-ed25519 AAAA",
            {
                "uid": "test",
                "sourceBootEntries": FACTS["sourceBootEntries"],
                "systemDisk": FACTS["disk"]["byId"],
            },
        )
        script = files["nebula/late.sh"].decode()
        self.assertEqual(script.count('in-target vgextend worker-vg "$disk"'), 2)
        self.assertEqual(script.count('in-target pvcreate --yes "$disk"'), 2)
        self.assertNotIn("virtio-os-disk", script)
        subprocess.run(["sh", "-n"], input=script, text=True, check=True)
        for serials in (["not-authorized"], ["os-disk"], ["data-one", "data-one"]):
            spec["installation"]["disk"]["workloadSerials"] = serials
            with self.assertRaisesRegex(ValueError, "additional erased"):
                installer.render_files(
                    spec,
                    facts,
                    "ssh-ed25519 AAAA",
                    {
                        "uid": "test",
                        "sourceBootEntries": FACTS["sourceBootEntries"],
                        "systemDisk": FACTS["disk"]["byId"],
                    },
                )
        spec["installation"]["disk"]["workloadSerials"] = ["data-one", "data-two"]
        facts["workloadDisks"].pop()
        with self.assertRaisesRegex(ValueError, "discovery differs"):
            installer.render_files(
                spec,
                facts,
                "ssh-ed25519 AAAA",
                {
                    "uid": "test",
                    "sourceBootEntries": FACTS["sourceBootEntries"],
                    "systemDisk": FACTS["disk"]["byId"],
                },
            )

    def test_worker_handoff_requires_every_declared_disk_in_the_workload_group(self):
        def query(args):
            if args[0] == "pvs":
                return {
                    "report": [
                        {
                            "pv": [
                                {"pv_name": "/dev/vda3", "vg_name": "worker-vg"},
                                {"pv_name": "/dev/vdb", "vg_name": "worker-vg"},
                            ]
                        }
                    ]
                }
            return {
                "blockdevices": [
                    {
                        "type": "disk",
                        "serial": "os" if args[-1] == "/dev/vda3" else "data",
                    }
                ]
            }

        with patch.object(storage, "json_command", side_effect=query):
            storage.verify_volume_group("worker-vg", {"os", "data"})
            with self.assertRaisesRegex(ValueError, "exactly the declared"):
                storage.verify_volume_group("worker-vg", {"os", "data", "missing"})

    def test_installed_storage_must_match_before_capi_handoff(self):
        receipt = {
            "uid": "request-123",
            "fingerprint": installer.fingerprint(SPEC),
            "sourceBootId": "source-boot",
        }
        responses = {
            "/var/lib/nebula-baremetal/installed.json": json.dumps(receipt),
            "/etc/os-release": "ID=debian\nVERSION_CODENAME=trixie\n",
        }

        def fake_path(name):
            return types.SimpleNamespace(read_text=lambda: responses[name])

        def command(args):
            if args[0] == "cat":
                return "installed-boot"
            if args[0] == "dpkg-query":
                return running_kernel_version
            if args[0] == "dpkg" and running_kernel_version == "6.12.107-1":
                raise subprocess.CalledProcessError(1, args)
            if args[0] == "vgs":
                return str(free_bytes)
            if args[0] == "lvs":
                return str(root_bytes)
            return "active"

        addresses = [
            {
                "addr_info": [
                    {"family": "inet", "scope": "global", "local": "192.0.2.10"},
                    {"family": "inet6", "scope": "global", "local": "2001:db8::10"},
                ]
            }
        ]
        with (
            patch.object(host_agent, "Path", fake_path),
            patch.object(host_agent, "command", command),
            patch.object(host_agent, "json_command", lambda args: addresses),
            patch.object(host_agent.platform, "node", lambda: SPEC["hostname"]),
        ):
            free_bytes, root_bytes = 16 * 1024**3, 16 * 1024**3
            self.assertTrue(host_agent.verify({"uid": "request-123", "spec": SPEC})["verified"])
            secured = copy.deepcopy(SPEC)
            secured["installation"]["minimumKernelVersion"] = "6.12.113-1"
            responses["/var/lib/nebula-baremetal/installed.json"] = json.dumps(
                {**receipt, "fingerprint": installer.fingerprint(secured)}
            )
            running_kernel_version = "6.12.107-1"
            with self.assertRaisesRegex(ValueError, "running kernel package"):
                host_agent.verify({"uid": "request-123", "spec": secured})
            running_kernel_version = "6.12.113-1"
            self.assertTrue(host_agent.verify({"uid": "request-123", "spec": secured})["verified"])
            responses["/var/lib/nebula-baremetal/installed.json"] = json.dumps(receipt)
            alias_spec = {**SPEC, "additionalIpv4Addresses": ["192.0.2.11"]}
            with self.assertRaisesRegex(ValueError, "another request or profile"):
                host_agent.verify({"uid": "request-123", "spec": alias_spec})
            responses["/var/lib/nebula-baremetal/installed.json"] = json.dumps(
                {**receipt, "fingerprint": installer.fingerprint(alias_spec)}
            )
            with self.assertRaisesRegex(ValueError, "additional IPv4 /32"):
                host_agent.verify({"uid": "request-123", "spec": alias_spec})
            addresses[0]["addr_info"].append(
                {"family": "inet", "scope": "global", "local": "192.0.2.11", "prefixlen": 32}
            )
            self.assertTrue(
                host_agent.verify({"uid": "request-123", "spec": alias_spec})["verified"]
            )
            responses["/var/lib/nebula-baremetal/installed.json"] = json.dumps(receipt)
            free_bytes, root_bytes = 0, 32 * 1024**3
            with self.assertRaisesRegex(ValueError, "storage"):
                host_agent.verify({"uid": "request-123", "spec": SPEC})

    def test_corrupt_download_never_becomes_a_boot_artifact(self):
        with tempfile.TemporaryDirectory() as temporary:
            destination = Path(temporary) / "kernel"

            def download(args):
                self.assertIn("=https", args)
                self.assertIn("--max-filesize", args)
                Path(args[args.index("--output") + 1]).write_bytes(b"corrupt download")

            with (
                patch.object(host_agent, "command", download),
                self.assertRaisesRegex(ValueError, "checksum"),
            ):
                host_agent.fetch_artifact(SPEC["installation"]["kernel"], destination)
            self.assertFalse(destination.exists())
            self.assertFalse(destination.with_suffix(".download").exists())


if __name__ == "__main__":
    unittest.main()
