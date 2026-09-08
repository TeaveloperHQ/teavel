using System.Text.Json;

namespace Teavel.M365;

/// <summary>
/// 채팅 통제를 걸기 <b>전</b>의 값. 되돌리기가 여기로 간다.
///
/// <para>
/// 메모리에만 두면 관리 화면을 닫는 순간 사라진다. 그런데 되돌릴 일은 대개 <b>한참 뒤에</b>
/// 온다 — 학년이 바뀌거나 학교 방침이 바뀔 때다. 그때 무엇으로 되돌릴지를 모르면
/// '되돌리기' 라는 말이 뜻을 잃는다. 그래서 학교가 정한 선언과 같은 자리에 적어 둔다.
/// </para>
/// <para>
/// <b>한 번 적으면 덮지 않는다.</b> 건 뒤의 값으로 덮으면 되돌릴 곳이 바로 그 '건 상태' 가
/// 되어 버린다. 되돌린 뒤에는 지운다 — 그때는 테넌트가 이미 그 값이므로, 다음에 읽을 때
/// 지금 값이 새 기준으로 다시 적힌다.
/// </para>
/// <para>
/// <b>관리자에게 파일 이야기를 하지 않는다.</b> 화면이 단추를 주고, 그 결과가 여기 남는다.
/// </para>
/// </summary>
public static class ChatBefore
{
    /// <remarks>
    /// <see cref="SchoolChoice"/> 옆이다 — payload 가 손대지 않는 자리라야 켤 때마다
    /// 덮이지 않는다.
    /// </remarks>
    public static string Path => System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Teaveloper", "Teavel", "school", "chat-before.json");

    /// <summary>적어 둔 것이 있으면 가져온다. 없거나 못 읽으면 <c>null</c>.</summary>
    public static Dictionary<string, string>? Load()
    {
        try
        {
            if (!File.Exists(Path)) return null;

            var got = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(Path));
            if (got is not { Count: > 0 }) return null;

            return new Dictionary<string, string>(got, StringComparer.OrdinalIgnoreCase);
        }
        catch
        {
            // 못 읽으면 없는 것으로 본다. 화면이 '처음 값을 못 읽었습니다' 라고 말하고,
            // 관리자는 [지금 상태 보기] 로 직접 확인할 수 있다.
            return null;
        }
    }

    /// <summary>아직 적힌 것이 없을 때만 적는다.</summary>
    public static void SaveOnce(IReadOnlyDictionary<string, string> values)
    {
        try
        {
            if (values.Count == 0 || File.Exists(Path)) return;

            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path)!);
            File.WriteAllText(Path, JsonSerializer.Serialize(values, Pretty));
        }
        catch
        {
            // 적지 못해도 화면은 돈다. 그때는 이번 판에서만 되돌릴 수 있다 —
            // 되돌리기 창이 그 사정을 그대로 말한다.
        }
    }

    /// <summary>되돌린 뒤에 지운다. 지금 테넌트 값이 곧 처음 값이 되었기 때문이다.</summary>
    public static void Forget()
    {
        try { if (File.Exists(Path)) File.Delete(Path); } catch { }
    }

    private static readonly JsonSerializerOptions Pretty = new() { WriteIndented = true };
}
