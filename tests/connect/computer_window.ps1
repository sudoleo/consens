# A window with one of everything, for computer.real.mjs on Windows. It writes
# how its parts stand into the file it is given.
param([string]$file)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$counts = @{ presses = 0; doubles = 0; rights = 0 }
$form = New-Object Windows.Forms.Form
$form.Text = 'consens test window'
$form.StartPosition = 'Manual'
$form.Location = '120,90'
$form.ClientSize = '560,420'
function Put($part, [string]$name, [int]$x, [int]$y, [int]$w, [int]$h) {
    $part.AccessibleName = $name
    $part.SetBounds($x, $y, $w, $h)
    $form.Controls.Add($part)
    $part
}
$button = Put (New-Object Windows.Forms.Button) 'Press me' 20 20 120 30
$button.Text = 'Press me'
$button.Add_Click({ $counts.presses += 1 })
$agree = Put (New-Object Windows.Forms.CheckBox) 'Agree' 160 24 100 22
$agree.Text = 'Agree'
$name = Put (New-Object Windows.Forms.TextBox) 'Name' 20 65 240 24
$name.Text = 'old'
$secret = Put (New-Object Windows.Forms.TextBox) 'Secret' 20 100 240 24
$secret.UseSystemPasswordChar = $true
$color = Put (New-Object Windows.Forms.ComboBox) 'Color' 20 135 160 28
$color.DropDownStyle = 'DropDownList'
[void]$color.Items.AddRange(@('Red', 'Green', 'Blue'))
$color.SelectedIndex = 0
$volume = Put (New-Object Windows.Forms.TrackBar) 'Volume' 20 175 240 40
$volume.Maximum = 100
$pad = Put (New-Object Windows.Forms.Label) 'Pad' 20 230 240 170
$pad.Text = 'Pad'
$pad.BackColor = 'Teal'
$pad.Add_DoubleClick({ $counts.doubles += 1 })
$pad.Add_MouseUp({ if ($_.Button -eq 'Right') { $counts.rights += 1 } })
$notes = Put (New-Object Windows.Forms.TextBox) 'Notes' 290 20 250 160
$notes.Multiline = $true
$notes.AcceptsReturn = $true
$notes.AcceptsTab = $true
$rows = Put (New-Object Windows.Forms.ListBox) 'Rows' 290 200 250 200
foreach ($i in 1..60) { [void]$rows.Items.Add("Row $i") }
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
    $now = @{ presses = $counts.presses; doubles = $counts.doubles; rights = $counts.rights; agree = $agree.Checked; name = $name.Text; secret = $secret.Text; notes = $notes.Text.Replace("`r`n", "`n"); color = [string]$color.SelectedItem; volume = $volume.Value; top = $rows.TopIndex }
    [IO.File]::WriteAllText("$file.new", ($now | ConvertTo-Json -Compress))
    Move-Item -Force "$file.new" $file
})
$timer.Start()
[void]$form.ShowDialog()
