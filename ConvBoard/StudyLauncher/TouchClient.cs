using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;

namespace TapBoard.StudyLauncher
{
    internal sealed class TouchClient : ITouchProxy, ITouchProbe
    {
        public byte[] Read(string target)
        {
            if (!LauncherServer.ValidTouchTarget(target)) throw new ArgumentException("허용되지 않은 터치 경로입니다.");
            var reading = Stopwatch.StartNew();
            var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:47831" + target);
            request.Proxy = null; request.AllowAutoRedirect = false; request.KeepAlive = false;
            request.Timeout = 750; request.ReadWriteTimeout = 750;
            request.Headers["X-TapBoard-Study"] = "1";
            request.Headers["Origin"] = "http://127.0.0.1:47831";
            using (var response = (HttpWebResponse)request.GetResponse())
            {
                if (response.StatusCode != HttpStatusCode.OK || response.ContentLength > 2 * 1024 * 1024)
                    throw new IOException("터치 서비스 응답이 올바르지 않습니다.");
                using (var input = response.GetResponseStream())
                using (var output = new MemoryStream())
                {
                    var buffer = new byte[8192];
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) != 0)
                    {
                        if (reading.ElapsedMilliseconds > 2000) throw new IOException("터치 응답 대기 시간이 지났습니다.");
                        if (output.Length + read > 2 * 1024 * 1024) throw new IOException("터치 응답 크기 제한을 넘었습니다.");
                        output.Write(buffer, 0, read);
                    }
                    return output.ToArray();
                }
            }
        }

        public TouchObservation Inspect()
        {
            try
            {
                var parser = new DataContractJsonSerializer(typeof(TouchSnapshot));
                TouchSnapshot snapshot;
                using (var stream = new MemoryStream(Read("/touch"))) snapshot = (TouchSnapshot)parser.ReadObject(stream);
                var session = snapshot.Session; var heartbeat = snapshot.Heartbeat;
                if (session == null || session.Schema != "tapboard-touch/v1" || string.IsNullOrEmpty(session.SessionId) ||
                    session.SessionId.Length > 128 || !Finite(session.StartedUnixMs) || session.StartedUnixMs <= 0 ||
                    session.Keyboard != "TapBoard+" && session.Keyboard != "ConvBoard")
                    return new TouchObservation { Error = "이전 버전 또는 알 수 없는 터치 서비스입니다. 새 배포 앱을 사용하세요." };
                string keyboard = session.Keyboard == "TapBoard+" ? "tapboard" : "convboard";
                double now = (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                if (heartbeat == null || heartbeat.Type != "heartbeat" || !Finite(heartbeat.T) || !Finite(heartbeat.WallUnixMs) || heartbeat.T < 0 ||
                    Math.Abs(now - heartbeat.WallUnixMs) > 1500 ||
                    Math.Abs(session.StartedUnixMs + heartbeat.T - heartbeat.WallUnixMs) > 50)
                    return new TouchObservation { Keyboard = keyboard, SessionId = session.SessionId,
                        Error = "터치 하트비트가 오래되었거나 PC 시계가 바뀌었습니다. 앱과 장치 상태를 확인하세요." };
                return new TouchObservation { Keyboard = keyboard, SessionId = session.SessionId, Ready = true };
            }
            catch (Exception error) { return new TouchObservation { Error = "터치 기록 연결 실패: " + error.GetBaseException().Message }; }
        }

        private static bool Finite(double value) { return !double.IsNaN(value) && !double.IsInfinity(value); }

        [DataContract]
        private sealed class TouchSnapshot
        {
            [DataMember(Name = "session")] public TouchSession Session { get; set; }
            [DataMember(Name = "heartbeat")] public TouchHeartbeat Heartbeat { get; set; }
        }
        [DataContract]
        private sealed class TouchSession
        {
            [DataMember(Name = "schema")] public string Schema { get; set; }
            [DataMember(Name = "keyboard")] public string Keyboard { get; set; }
            [DataMember(Name = "sessionId")] public string SessionId { get; set; }
            [DataMember(Name = "startedUnixMs")] public double StartedUnixMs { get; set; }
        }
        [DataContract]
        private sealed class TouchHeartbeat
        {
            [DataMember(Name = "type")] public string Type { get; set; }
            [DataMember(Name = "t")] public double T { get; set; }
            [DataMember(Name = "wallUnixMs")] public double WallUnixMs { get; set; }
        }
    }
}
