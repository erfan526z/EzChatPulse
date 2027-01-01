using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace EzChatPulse
{
    // WebView2 reports an origin for notifications and a full URL for navigation.
    // Match the exact, canonical origin embedded by the build. Only the root
    // document may navigate; blob: attachments use the save dialog exclusively.
    internal static class Navigation
    {
        internal static bool Trusted(string address) =>
            address == Client.Origin || address == Client.Origin + "/" ||
            (address != null && (address.StartsWith(Client.Origin + "/?", StringComparison.Ordinal) ||
                                 address.StartsWith(Client.Origin + "/#", StringComparison.Ordinal)));

        internal static bool Attachment(string page, string address) =>
            Trusted(page) && address != null && address.StartsWith("blob:" + Client.Origin + "/", StringComparison.Ordinal);

        internal static string SuggestedName(string path)
        {
            var name = new StringBuilder();
            var invalid = Path.GetInvalidFileNameChars();
            string value = path ?? "";
            int start = Math.Max(value.LastIndexOf('/'), value.LastIndexOf('\\')) + 1;
            foreach (char c in value.Substring(start))
            {
                if (!char.IsControl(c) && char.GetUnicodeCategory(c) != UnicodeCategory.Format &&
                    Array.IndexOf(invalid, c) < 0) name.Append(c);
            }
            string result = name.ToString().Trim(' ', '.');
            return result.Length == 0 ? "download" : result;
        }
    }
}
