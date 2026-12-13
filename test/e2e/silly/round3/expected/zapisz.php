<?php
$conn = mysqli_connect("localhost", "root", "", "szkola");
$przedmiot = $_POST["przedmiot"];
$ocena = $_POST["ocena"];
$tekst = <<<TXT
Ocena: = $ocena
TXT;
if ($ocena == 6) {
    echo "Celujący";
}
$wynik = mysqli_query($conn, "SELECT * FROM oceny WHERE przedmiot LIKE 'Fiz%'");
while ($w = mysqli_fetch_assoc($wynik)) {
    echo $w['przedmiot'] . " " . $w['ocena'];
}
mysqli_close($conn);
?>
