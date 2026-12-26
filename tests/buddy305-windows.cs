using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Haoduoyu.OriginalUi;
using Haoduoyu.OriginalUi.Policy;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
internal static class Buddy305Evidence {
    const BindingFlags Members=BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public;
    static object Data(string path) {
        var scope=new string('a',64);
        object Chat(string who)=>new {epoch=0,messages=Enumerable.Range(1,34).Select(n=>new {id=who+n,role=n%2==0?"buddy":"me",state="done",
            text=n==34?"最新一条合成回复 · 34":(n%2==0?"示例回复 · ":"测试消息 · ")+n,at=DateTime.UtcNow.AddSeconds((n-34)*10)})};
        return path switch {
            "/api/v1/auth/me"=>new {id="fixture",username="合成测试",login=true,publicBusiness=true,csrfToken="test",recordingScope=scope},
            "/api/v1/buddy"=>new {chat=true,tasks=Array.Empty<int>(),now=DateTime.UtcNow},
            "/api/v1/auth/ayah-devices"=>new {state="none",devices=Array.Empty<int>()},
            "/api/v1/auth/buddy-chat-devices"=>new {state="allowed",grant="demo",devices=new[]{new {id="self",label="合成设备",current=true,allowed_at=DateTime.UtcNow}}},
            "/api/v1/buddy/chat"=>new {device="allowed",grant="demo",chats=new{aya=Chat("aya"),erha=Chat("erha")},desk=new{on=new{aya="all",erha="all"}},can=new{aya="",erha=""}},
            "/api/v1/focus/current"=>new {session=(string?)null,today=new{total_seconds=0}},
            "/api/v1/accounts"=>Array.Empty<int>(),
            "/api/v1/recordings/enabled"=>new {enabled=false},
            _=>new {items=Array.Empty<int>(),days=Array.Empty<int>(),entries=Array.Empty<int>(),has_more=false,scope_id=scope,projection="current",complete=true}
        };
    }
    internal static int Run(Application app, AssetCatalog assets,string installed,string output) {
        var temp=Environment.GetEnvironmentVariable("RUNNER_TEMP")!;
        if(Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true"||Dns.GetHostAddresses("haoduoyu.xyz").Any(ip=>!IPAddress.IsLoopback(ip)))throw new Exception("Expected isolated CI");
        int version=303,code=1;
        var root=Path.Combine(temp,"buddy-probe");
        var w=new OriginalUiWindow(assets,FileSystemTrust.PrepareProfile(root),Path.Combine(root,"Recovery"),false)
            {Title="好多鱼工作台",LiveWebsite=true,IsolatedWebsiteFixture=true};
        var browser=(WebView2CompositionControl)typeof(OriginalUiWindow).GetField("browser",Members)!.GetValue(w)!;
        browser.CoreWebView2InitializationCompleted+=(_,args)=>{
            if(!args.IsSuccess)return;
            var core=browser.CoreWebView2;
            core.AddWebResourceRequestedFilter("https://haoduoyu.xyz/*",CoreWebView2WebResourceContext.All,CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested+=(_,e)=>{
                var url=new Uri(e.Request.Uri);
                if(url.Host!="haoduoyu.xyz")return;
                var path=url.AbsolutePath;
                var name=path=="/"?"index.html":Path.GetFileName(path);
                var file=Path.Combine(temp,"web"+version,"public",name);
                void Send(byte[] bytes,string type,int status=200)=>e.Response=core.Environment.CreateWebResourceResponse(new MemoryStream(bytes),status,
                    status==200?"OK":"Not Found","Content-Type: "+type+"\r\nCache-Control: no-store");
                if(path.StartsWith("/api/v1/")&&e.Request.Method=="GET")Send(JsonSerializer.SerializeToUtf8Bytes(new{data=Data(path)}),"application/json");
                else if(path!="/sw.js"&&e.Request.Method=="GET"&&File.Exists(file))Send(File.ReadAllBytes(file),Path.GetExtension(name) switch {
                    ".html"=>"text/html; charset=utf-8",".js"=>"application/javascript; charset=utf-8",".css"=>"text/css; charset=utf-8",
                    ".webp"=>"image/webp",".svg"=>"image/svg+xml",".webmanifest"=>"application/manifest+json",_=>"application/octet-stream"});
                else Send(Array.Empty<byte>(),"text/plain",404);
            };
        };
        void Note(string line){Console.WriteLine(line);File.AppendAllText(Path.Combine(output,"report.txt"),line+"\n");}
        var dummy=Path.Combine(temp,"dummy.msi");File.WriteAllBytes(dummy,new byte[1024*1024]);
        var release=new UpdateReleaseFixture(dummy,"3.11.7","3.11.8");
        using var http=new HttpClient(release);
        w.Loaded+=async (_,_)=>{
            async Task Wait(Func<Task<bool>> read,string label){
                for(int i=0;i<140;i++){try{if(await read())return;}catch{}await Task.Delay(160);}
                throw new Exception("Timeout: "+label);
            }
            async Task<bool> Js(string expr)=>await w.Core.ExecuteScriptAsync("Boolean("+expr+")")=="true";
            async Task Ready()=>await Wait(()=>Js("document.querySelector('#buddy-chat-form:not([hidden])') && document.querySelector('[data-id=aya34]') && document.querySelector('[name=haoduoyu-web-build]').content==='"+version+"'"),"chat "+version);
            async Task Frame(string label){
                await Ready();await Task.Delay(450);
                var m=await w.Core.ExecuteScriptAsync("""
                  (()=>{
                    const box=s=>{const el=document.querySelector(s);if(!el)return null;const b=el.getBoundingClientRect();return [b.top,b.bottom,b.height].map(Math.round)};
                    const log=document.querySelector('#buddy-chat-log');
                    return {view:[innerWidth,innerHeight],scale:devicePixelRatio,y:scrollY,card:box('#desktop-update-settings'),chat:box('#buddy-chat'),log:box('#buddy-chat-log'),
                      gap:log.scrollHeight-log.scrollTop-log.clientHeight,latest:box('[data-id=aya34]'),input:box('.buddy-chat-text'),send:box('.buddy-chat-send')};
                  })()
                  """);
                Note(label+" "+m);
                using var capture=File.Create(Path.Combine(output,label+".png"));
                await w.Core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,capture);
                using var doc=JsonDocument.Parse(m);var row=doc.RootElement;
                var height=row.GetProperty("view")[1].GetInt32();
                bool card=row.GetProperty("card").ValueKind!=JsonValueKind.Null;
                if(card!=(version==303))throw new Exception("Wrong settings placement");
                if(version==305 && (row.GetProperty("input")[1].GetInt32()>height||row.GetProperty("send")[1].GetInt32()>height||
                    row.GetProperty("latest")[1].GetInt32()>row.GetProperty("log")[1].GetInt32()+1||Math.Abs(row.GetProperty("gap").GetDouble())>2))
                    throw new Exception("Input or latest message clipped");
            }
            try{
                w.WatchUpdates(root,http);
                var surface=(Panel)typeof(OriginalUiWindow).GetField("windowSurface",Members)!.GetValue(w)!;
                var card=surface.Children.OfType<UpdateCard>().Single();
                using var menu=new System.Windows.Forms.ContextMenuStrip();
                w.AddUpdateMenuItem(menu);
                if(menu.Items.Count==0||!menu.Items[0].Enabled)throw new Exception("Tray check missing");
                var capture=new LiveCapture(w,output);
                await Wait(()=>Js("document.querySelector('#page-header .buddy-entry')"),"home");
                w.WindowState=WindowState.Normal;w.Width=1445;w.Height=908;w.Left=0;w.Top=0;
                await w.Core.ExecuteScriptAsync("document.querySelector('#page-header .buddy-entry').click()");
                await Frame("303-before");
                version=305;
                w.Core.Navigate("https://haoduoyu.xyz/?page=buddy");
                await Frame("305-after");
                foreach(var percent in new[]{75,85,100,110,125,150,175,200}){
                    browser.ZoomFactor=percent/100d;
                    await Frame("305-zoom-"+percent);
                }
                browser.ZoomFactor=1;w.Width=1366;w.Height=768;await Task.Delay(400);
                foreach(var percent in new[]{100,125,150,175,200}){
                    browser.ZoomFactor=percent/100d;
                    await Frame("305-small-"+percent);
                }
                browser.ZoomFactor=1;w.Width=1445;w.Height=908;await Task.Delay(400);
                var hold=release.HoldApi=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                menu.Items[0].PerformClick();
                await Wait(()=>Task.FromResult(card.IsVisible&&card.Message.Text=="正在检查更新…"),"tray checking");
                await Frame("305-checking");
                hold.TrySetResult(true);
                await Wait(()=>Task.FromResult(card.IsVisible&&card.Message.Text=="已是最新版"),"tray latest");
                await Frame("305-latest");
                release.Newer=release.RejectDigest=true;menu.Items[0].PerformClick();
                await Wait(()=>Task.FromResult(card.Message.Text.StartsWith("检查更新失败")),"update failure");
                await Frame("305-failed");
                release.RejectDigest=false;menu.Items[0].PerformClick();
                await Wait(()=>Task.FromResult(card.Install.IsVisible&&card.Message.Text=="3.11.7 → 3.11.8"),"native upgrade prompt");
                await Frame("305-ready");
                await capture.Still("native-ready",foreground:card);
                await Wait(()=>Task.FromResult(Windows.UI.Notifications.ToastNotificationManager.History.GetHistory(App.ProductionWorkspaceName)
                    .Any(item=>item.Tag=="desktop-update")),"Windows update toast");
                Note("Tray manual check, latest, failure, native upgrade prompt and Windows toast history passed");
                await w.Core.ExecuteScriptAsync("document.querySelector('#site-nav [data-nav=settings]').click()");
                await Wait(()=>Js("document.querySelector('[data-action=settings-tab][data-tab=about]')"),"settings");
                await w.Core.ExecuteScriptAsync("document.querySelector('[data-action=settings-tab][data-tab=about]').click()");
                await Wait(()=>Js("document.querySelector('[data-client-slot=about] > #desktop-update-settings #desktop-update') && document.querySelector('#desktop-update-line').textContent.includes('有可用更新 3.11.8')"),"settings available");
                await w.Core.ExecuteScriptAsync("document.querySelector('#desktop-update-settings').scrollIntoView({block:'center'})");
                await Task.Delay(400);await capture.Still("native-about",foreground:card);
                await w.Core.ExecuteScriptAsync("history.back()");
                await Frame("305-return");
                code=0;
            }catch(Exception ex){
                Note(ex.ToString());
                try{Note(await w.Core.ExecuteScriptAsync("JSON.stringify({status:document.readyState,header:document.querySelector('h1')?.textContent,body:document.body.innerText.slice(0,450)})"));}catch{}
            }
            typeof(OriginalUiWindow).GetField("closeAuthorized",Members)!.SetValue(w,true);
            w.Close();app.Shutdown(code);
        };
        w.Show();app.Run();return code;
    }
}
