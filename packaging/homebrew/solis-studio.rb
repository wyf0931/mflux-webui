cask "solis-studio" do
  arch arm: "arm64"

  version "0.2.0"
  sha256 :no_check # 发版 CI 自动回填 SHA256SUMS.txt 中对应 DMG 校验值

  url "https://github.com/wyf0931/mflux-webui/releases/download/desktop-v#{version}/Solis-Studio_#{version}_macos-#{arch}.dmg"
  name "Solis Studio"
  desc "Apple Silicon native AI image creation studio powered by MLX"
  homepage "https://github.com/wyf0931/mflux-webui"

  depends_on macos: ">= :sonoma"
  depends_on arch: :arm64

  app "Solis Studio.app"

  zap trash: [
    "~/Library/Application Support/ai.ohmyagent.solis",
    "~/Library/Caches/ai.ohmyagent.solis",
    "~/Library/Logs/ai.ohmyagent.solis",
  ]
end
