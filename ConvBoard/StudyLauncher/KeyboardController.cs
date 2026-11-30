using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

namespace TapBoard.StudyLauncher
{
    internal sealed class KeyboardController : ILauncherController
    {
        private readonly IKeyboardHost host;
        private readonly ITouchProbe probe;
        private readonly object stateLock = new object();
        private LauncherStatus state = new LauncherStatus(null, false, false, null);
        private int changing;

        internal KeyboardController(IKeyboardHost host, ITouchProbe probe) { this.host = host; this.probe = probe; }

        private LauncherStatus Save(string keyboard, bool ready, string error)
        {
            lock (stateLock)
            {
                state = new LauncherStatus(keyboard, ready, false, error);
                return new LauncherStatus(keyboard, ready, false, error);
            }
        }
        private LauncherStatus Busy()
        {
            lock (stateLock) return new LauncherStatus(state.Keyboard, false, true, null);
        }
        public LauncherStatus GetStatus()
        {
            if (Volatile.Read(ref changing) != 0) return Busy();
            try
            {
                var processes = host.GetProcesses();
                int? owner = host.GetFeedOwner();
                if (owner.HasValue)
                {
                    var process = processes.FirstOrDefault(p => p.Id == owner.Value);
                    if (process == null) return Save(null, false, "다른 폴더의 앱 또는 다른 프로그램이 47831 포트를 사용합니다. 해당 프로그램을 직접 종료하세요.");
                    var observed = probe.Inspect();
                    if (observed.Ready && observed.Keyboard == process.Keyboard)
                        return Save(process.Keyboard, true, null);
                    return Save(process.Keyboard, false, observed.Error ?? "앱의 터치 기록 출처가 일치하지 않습니다. 앱을 종료한 뒤 다시 실행하세요.");
                }
                if (processes.Count > 0)
                    return Save(processes.Count == 1 ? processes[0].Keyboard : null, false,
                        "키보드 앱이 터치 서비스를 준비하지 못했습니다. 앱의 오류창, 멀티터치 장치와 설정을 확인하세요.");
                lock (stateLock) return new LauncherStatus(null, false, false, state.Error);
            }
            catch (Exception error) { return Save(null, false, "앱 상태 확인 실패: " + error.GetBaseException().Message); }
        }

        public SwitchResult Switch(string keyboard)
        {
            if (!LaunchCommand.IsKeyboard(keyboard)) return new SwitchResult(400, new LauncherStatus(null, false, false, "허용되지 않은 키보드입니다."));
            if (Interlocked.CompareExchange(ref changing, 1, 0) != 0) return new SwitchResult(409, Busy());
            try { return SwitchCore(keyboard); }
            catch (Exception error) { return Failure(503, keyboard, "앱 실행 실패: " + error.GetBaseException().Message); }
            finally { Volatile.Write(ref changing, 0); }
        }

        private SwitchResult Failure(int code, string keyboard, string error)
        { return new SwitchResult(code, Save(keyboard, false, error)); }

        private SwitchResult SwitchCore(string keyboard)
        {
            if (!host.Exists(keyboard)) return Failure(503, null, LaunchCommand.Marker(keyboard) + ".exe가 없습니다. 배포 ZIP의 모든 파일을 같은 폴더에 압축 해제하세요.");
            IList<KeyboardProcess> processes = host.GetProcesses();
            int? owner = host.GetFeedOwner();
            if (owner.HasValue && !processes.Any(p => p.Id == owner.Value))
                return Failure(409, null, "다른 위치의 앱 또는 다른 프로그램이 47831 포트를 사용합니다. 직접 종료한 뒤 다시 선택하세요.");
            var targets = processes.Where(p => p.Keyboard == keyboard).ToList();
            if (targets.Count > 1) return Failure(409, keyboard, "같은 키보드 앱이 여러 개 실행 중입니다. 중복 창을 직접 종료하세요.");
            var others = processes.Where(p => p.Keyboard != keyboard).ToList();
            foreach (var process in others)
                if (!host.HasExited(process) && !host.Close(process))
                    return Failure(409, process.Keyboard, "기존 키보드 앱을 정상 종료할 수 없습니다. 해당 앱 창을 직접 닫고 다시 선택하세요.");
            long closeDeadline = host.NowMilliseconds + 5000;
            while (others.Any(p => !host.HasExited(p)))
            {
                if (host.NowMilliseconds >= closeDeadline)
                    return Failure(409, null, "기존 키보드 앱의 종료를 기다리는 시간이 지났습니다. 강제 종료하지 않았습니다. 앱 창을 직접 닫으세요.");
                host.Sleep(100);
            }
            owner = host.GetFeedOwner();
            if (owner.HasValue && !targets.Any(p => p.Id == owner.Value && !host.HasExited(p)))
                return Failure(409, null, "기존 터치 서비스가 47831 포트를 사용 중입니다. 해당 앱을 종료한 뒤 다시 시도하세요.");
            // Keep an existing target process/session, but first close any other owned keyboard.
            KeyboardProcess selected = targets.Count == 1 && !host.HasExited(targets[0]) ? targets[0] : host.Start(keyboard);
            long readyDeadline = host.NowMilliseconds + 8000;
            string lastError = null;
            do
            {
                if (host.HasExited(selected))
                    return Failure(503, keyboard, "키보드 앱이 준비되기 전에 종료되었습니다. 멀티터치 장치, 디스플레이 보정값과 앱 오류를 확인하세요.");
                owner = host.GetFeedOwner();
                if (owner.HasValue && owner.Value != selected.Id)
                    return Failure(409, keyboard, "다른 프로그램이 터치 포트를 차지했습니다. 해당 프로그램을 직접 종료하세요.");
                if (owner == selected.Id)
                {
                    var observed = probe.Inspect();
                    if (observed.Ready && observed.Keyboard == keyboard)
                        return new SwitchResult(200, Save(keyboard, true, null));
                    lastError = observed.Error;
                }
                host.Sleep(100);
            } while (host.NowMilliseconds < readyDeadline);
            return Failure(503, keyboard, "8초 안에 터치 기록이 준비되지 않았습니다. 앱 오류창과 멀티터치 연결을 확인하고 앱을 닫은 뒤 다시 선택하세요." +
                (string.IsNullOrEmpty(lastError) ? "" : " " + lastError));
        }
    }
}
