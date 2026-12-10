using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MesaDeIAsLauncher {
    internal class SubStream : Stream {
        private readonly Stream _base;
        private readonly long _offset;
        private readonly long _length;
        private long _pos;

        public SubStream(Stream baseStream, long offset, long length) {
            _base = baseStream;
            _offset = offset;
            _length = length;
            _base.Seek(offset, SeekOrigin.Begin);
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return _length; } }
        public override long Position {
            get { return _pos; }
            set { Seek(value, SeekOrigin.Begin); }
        }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) {
            long rem = _length - _pos;
            if (rem <= 0) return 0;
            if (count > rem) count = (int)rem;
            _base.Seek(_offset + _pos, SeekOrigin.Begin);
            int n = _base.Read(buffer, offset, count);
            _pos += n;
            return n;
        }
        public override long Seek(long offset, SeekOrigin origin) {
            long next = origin == SeekOrigin.Begin ? offset : (origin == SeekOrigin.Current ? _pos + offset : _length + offset);
            if (next < 0) next = 0;
            if (next > _length) next = _length;
            _pos = next;
            return _pos;
        }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }

    internal class SplashForm : Form {
        private readonly Label _statusLabel;
        private readonly Label _pctLabel;
        private int _progress;
        private readonly Panel _barPanel;

        public SplashForm() {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(390, 148);
            BackColor = Color.FromArgb(13, 17, 23);
            DoubleBuffered = true;
            TopMost = true;
            Text = "Mesa de IAs";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var title = new Label {
                Text = "Mesa de IAs",
                ForeColor = Color.FromArgb(240, 246, 252),
                Font = new Font("Segoe UI", 14f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(28, 26)
            };
            Controls.Add(title);

            _statusLabel = new Label {
                Text = "Iniciando...",
                ForeColor = Color.FromArgb(139, 148, 158),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
                AutoSize = false,
                Size = new Size(275, 22),
                Location = new Point(28, 62)
            };
            Controls.Add(_statusLabel);

            _pctLabel = new Label {
                Text = "",
                ForeColor = Color.FromArgb(139, 148, 158),
                Font = new Font("Consolas", 9f, FontStyle.Regular),
                TextAlign = ContentAlignment.MiddleRight,
                Size = new Size(58, 22),
                Location = new Point(304, 62)
            };
            Controls.Add(_pctLabel);

            _barPanel = new Panel {
                Location = new Point(28, 96),
                Size = new Size(334, 8),
                BackColor = Color.FromArgb(33, 38, 45)
            };
            _barPanel.Paint += (s, e) => {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                int w = (int)(_barPanel.Width * (Math.Max(0, Math.Min(100, _progress)) / 100.0));
                if (w > 0) {
                    using (var b = new SolidBrush(Color.FromArgb(59, 130, 246))) {
                        e.Graphics.FillRectangle(b, 0, 0, w, _barPanel.Height);
                    }
                }
            };
            Controls.Add(_barPanel);

            Paint += (s, e) => {
                using (var pen = new Pen(Color.FromArgb(48, 54, 61), 1)) {
                    e.Graphics.DrawRectangle(pen, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
                }
            };
        }

        public void SetState(string text, int pct) {
            if (IsDisposed) return;
            if (InvokeRequired) {
                try { BeginInvoke(new Action(() => SetState(text, pct))); } catch { }
                return;
            }
            _statusLabel.Text = text;
            _progress = pct;
            _pctLabel.Text = pct > 0 ? (pct + "%") : "";
            _barPanel.Invalidate();
        }
    }

    internal static class Program {
        private const string MAGIC = "MESAZIP1";
        private static readonly string BUILD_ID = "__BUILD_ID__";

        [STAThread]
        private static void Main(string[] args) {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            var splash = new SplashForm();
            splash.Shown += (s, e) => {
                Task.Run(() => RunBoot(splash, args));
            };
            Application.Run(splash);
        }

        private static void RunBoot(SplashForm splash, string[] args) {
            try {
                string exePath = Application.ExecutablePath;
                string rootDir = Path.GetDirectoryName(exePath) ?? Environment.CurrentDirectory;
                string appDir = Path.Combine(rootDir, "app");
                string targetExe = Path.Combine(appDir, "Mesa de IAs.exe");
                string verFile = Path.Combine(appDir, ".version");

                bool ready = File.Exists(targetExe) && File.Exists(verFile) && File.ReadAllText(verFile).Trim() == BUILD_ID;

                if (!ready) {
                    bool isUpdate = Directory.Exists(appDir);
                    splash.SetState(isUpdate ? "Atualizando Mesa de IAs..." : "Preparando Mesa de IAs (1ª vez)...", 5);
                    ExtractPayload(exePath, appDir, splash, isUpdate);
                    File.WriteAllText(verFile, BUILD_ID, Encoding.UTF8);
                } else {
                    splash.SetState("Iniciando Mesa de IAs...", 85);
                }

                splash.SetState("Abrindo janela...", 100);
                var psi = new ProcessStartInfo {
                    FileName = targetExe,
                    WorkingDirectory = rootDir,
                    UseShellExecute = false
                };
                psi.EnvironmentVariables["PORTABLE_EXECUTABLE_DIR"] = rootDir;
                if (args.Length > 0) psi.Arguments = string.Join(" ", args);

                var proc = Process.Start(psi);
                if (proc != null) {
                    // Aguarda a janela principal aparecer (máx. 6s) antes de fechar o splash
                    for (int i = 0; i < 60; i++) {
                        Thread.Sleep(100);
                        if (proc.HasExited) break;
                        try {
                            proc.Refresh();
                            if (proc.MainWindowHandle != IntPtr.Zero) {
                                Thread.Sleep(250);
                                break;
                            }
                        } catch { }
                    }
                }
            } catch (Exception ex) {
                MessageBox.Show("Erro ao iniciar Mesa de IAs:\n\n" + ex.Message, "Mesa de IAs", MessageBoxButtons.OK, MessageBoxIcon.Error);
            } finally {
                try { splash.BeginInvoke(new Action(() => splash.Close())); } catch { }
            }
        }

        private static void ExtractPayload(string exePath, string appDir, SplashForm splash, bool isUpdate) {
            using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (fs.Length < 24) throw new InvalidOperationException("Pacote corrompido (sem dados embutidos).");
                fs.Seek(-24, SeekOrigin.End);
                var footer = new byte[24];
                fs.Read(footer, 0, 24);
                string magic = Encoding.ASCII.GetString(footer, 16, 8);
                if (magic != MAGIC) throw new InvalidOperationException("Executável sem pacote embutido (assinatura ausente).");

                long zipOffset = BitConverter.ToInt64(footer, 0);
                long zipLength = BitConverter.ToInt64(footer, 8);
                if (zipOffset <= 0 || zipLength <= 0 || zipOffset + zipLength > fs.Length - 24) {
                    throw new InvalidOperationException("Cabeçalho de pacote inválido.");
                }

                Directory.CreateDirectory(appDir);
                using (var sub = new SubStream(fs, zipOffset, zipLength))
                using (var zip = new ZipArchive(sub, ZipArchiveMode.Read, true)) {
                    int total = Math.Max(1, zip.Entries.Count);
                    int done = 0;
                    int lastPct = -1;
                    string prefix = isUpdate ? "Atualizando Mesa de IAs..." : "Preparando Mesa de IAs (1ª vez)...";
                    foreach (var entry in zip.Entries) {
                        string dest = Path.GetFullPath(Path.Combine(appDir, entry.FullName));
                        string baseFull = Path.GetFullPath(appDir) + Path.DirectorySeparatorChar;
                        if (!dest.StartsWith(baseFull, StringComparison.OrdinalIgnoreCase)) continue;
                        if (string.IsNullOrEmpty(entry.Name)) {
                            Directory.CreateDirectory(dest);
                        } else {
                            string parent = Path.GetDirectoryName(dest);
                            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                            using (var src = entry.Open())
                            using (var dst = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None)) {
                                src.CopyTo(dst);
                            }
                        }
                        done++;
                        int pct = 5 + (int)((done * 90.0) / total);
                        if (pct != lastPct) {
                            lastPct = pct;
                            splash.SetState(prefix, pct);
                        }
                    }
                }
            }
        }
    }
}
